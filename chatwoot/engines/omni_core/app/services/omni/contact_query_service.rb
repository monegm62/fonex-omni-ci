# frozen_string_literal: true

module Omni
  # Pure-Arel search, tag/attribute filtering, and index-aligned sorting over Chatwoot `::Contact` (🟡 7).
  # Aligns default `last_activity_at DESC NULLS LAST` ordering with `index_contacts_on_account_id_and_last_activity_at`
  # and search predicates with `index_contacts_on_name_email_phone_number_identifier` (pg_trgm GIN).
  class ContactQueryService
    SORTABLE_COLUMNS = {
      'name' => :name,
      'phone_number' => :phone_number,
      'last_activity_at' => :last_activity_at,
      'created_at' => :created_at
    }.freeze

    def initialize(account:, params: {})
      @account = account
      @params = params.respond_to?(:to_unsafe_h) ? params.to_unsafe_h.symbolize_keys : params.to_h.symbolize_keys
    end

    def filtered_relation
      rel = ::Contact.where(account_id: @account.id)
      rel = apply_search(rel, @params[:q])
      rel = apply_tags(rel, @params[:tags].presence || @params[:tag])
      rel = apply_country(rel, @params[:country])
      rel = apply_presence_flags(rel)
      rel = apply_last_seen_range(rel)
      apply_sort(rel)
    end

    private

    def apply_search(rel, raw_query)
      term = raw_query.to_s.strip
      return rel if term.blank?

      tbl = ::Contact.arel_table
      pattern = "%#{ActiveRecord::Base.sanitize_sql_like(term)}%"
      rel.where(search_expression(tbl).matches(pattern))
    end

    def search_expression(tbl)
      space = Arel::Nodes.build_quoted(' ')
      empty = Arel::Nodes.build_quoted('')
      parts = %i[name email phone_number identifier].map { |col| Arel::Nodes::NamedFunction.new('coalesce', [tbl[col], empty]) }
      parts.reduce do |acc, node|
        Arel::Nodes::InfixOperation.new('||', Arel::Nodes::InfixOperation.new('||', acc, space), node)
      end
    end

    def apply_tags(rel, raw_tags)
      tags = Array(raw_tags).flat_map { |t| t.to_s.split(',') }.map { |t| t.strip.downcase }.reject(&:blank?).uniq
      return rel if tags.empty?

      tag_ids = ActsAsTaggableOn::Tag.where(name: tags).pluck(:id)
      return rel.none if tag_ids.empty?

      taggings_t = ActsAsTaggableOn::Tagging.arel_table
      contacts_t = ::Contact.arel_table
      subq = taggings_t.project(1).where(
        taggings_t[:tag_id].in(tag_ids)
          .and(taggings_t[:taggable_type].eq('Contact'))
          .and(taggings_t[:context].eq('labels'))
          .and(taggings_t[:taggable_id].eq(contacts_t[:id]))
      )
      rel.where(subq.exists)
    end

    def apply_country(rel, raw_country)
      val = raw_country.to_s.strip
      return rel if val.blank?

      tbl = ::Contact.arel_table
      pattern = "%#{ActiveRecord::Base.sanitize_sql_like(val)}%"
      json_country = Arel::Nodes::InfixOperation.new('->>', tbl[:additional_attributes], Arel::Nodes.build_quoted('country'))
      rel.where(tbl[:country_code].matches(pattern).or(json_country.matches(pattern)))
    end

    def apply_presence_flags(rel)
      bool = ActiveModel::Type::Boolean.new
      tbl = ::Contact.arel_table
      rel = rel.where(tbl[:phone_number].not_eq(nil).and(tbl[:phone_number].not_eq(''))) if bool.cast(@params[:has_phone])
      rel = rel.where(tbl[:email].not_eq(nil).and(tbl[:email].not_eq(''))) if bool.cast(@params[:has_email])
      rel
    end

    def apply_last_seen_range(rel)
      tbl = ::Contact.arel_table
      if @params[:last_seen_from].present?
        from_t = Time.zone.parse(@params[:last_seen_from].to_s)
        rel = rel.where(tbl[:last_activity_at].gteq(from_t)) if from_t
      end
      if @params[:last_seen_to].present?
        to_t = Time.zone.parse(@params[:last_seen_to].to_s)
        rel = rel.where(tbl[:last_activity_at].lteq(to_t)) if to_t
      end
      rel
    end

    def apply_sort(rel)
      col = SORTABLE_COLUMNS.fetch(@params[:sort_by].to_s, :last_activity_at)
      dir = @params[:sort_dir].to_s.downcase == 'asc' ? :asc : :desc
      tbl = ::Contact.arel_table
      order_node = dir == :asc ? tbl[col].asc : tbl[col].desc
      return rel.reorder(Arel::Nodes::NullsLast.new(order_node)) if col == :last_activity_at

      rel.reorder(order_node, tbl[:id].desc)
    end
  end
end
