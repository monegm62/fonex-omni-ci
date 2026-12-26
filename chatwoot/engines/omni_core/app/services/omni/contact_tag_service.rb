# frozen_string_literal: true

module Omni
  # Manages workspace Contact Tags directly over Chatwoot's account-scoped `::Label` catalog (🟠 1).
  # Contact Tags and Conversation Labels share one catalog, using Chatwoot's `Labels::UpdateJob`
  # and `Labels::RemoveAssociationsJob` without ever mutating global `tags` rows.
  class ContactTagService
    HEX_COLOR_REGEX = /\A#[0-9A-Fa-f]{6}\z/

    def initialize(account:, user:, request: nil)
      @account = account
      @user = user
      @request = request
    end

    def list(query: nil)
      rel = @account.labels.reorder(:title)
      if query.present?
        pattern = "%#{ActiveRecord::Base.sanitize_sql_like(query.to_s.strip.downcase)}%"
        rel = rel.where(::Label.arel_table[:title].matches(pattern))
      end
      labels = rel.to_a
      counts = contact_counts_by_title(labels.map(&:title))
      labels.map { |lbl| serialize(lbl, counts[lbl.title] || 0) }
    end

    def create!(params)
      title = normalize_title(params[:title] || params[:name])
      color = normalize_color(params[:color])
      label = @account.labels.create!(
        title: title, color: color, description: params[:description].to_s.strip, show_on_sidebar: true
      )
      sync_conversation_label_create(label)
      record_audit!('contact_tag.created', label.id, { title: label.title, color: label.color })
      serialize(label, 0)
    end

    def update!(label, params)
      old_title = label.title
      updates = {}
      updates[:title] = normalize_title(params[:title] || params[:name]) if params.key?(:title) || params.key?(:name)
      updates[:color] = normalize_color(params[:color]) if params.key?(:color)
      updates[:description] = params[:description].to_s.strip if params.key?(:description)
      label.update!(updates) if updates.any?
      sync_conversation_label_update(old_title, label)
      record_audit!('contact_tag.updated', label.id, { old_title: old_title, title: label.title, color: label.color })
      counts = contact_counts_by_title([label.title])
      serialize(label, counts[label.title] || 0)
    end

    def destroy!(label)
      label_id = label.id
      label_title = label.title
      deleted_at = Time.current
      label.destroy!
      ::Labels::RemoveAssociationsJob.perform_later(
        label_title: label_title, account_id: @account.id, label_deleted_at: deleted_at
      )
      Omni::ConversationLabel.for_account(@account.id).where(slug: label_title).destroy_all
      record_audit!('contact_tag.deleted', label_id, { title: label_title })
    end

    # Single grouped query over `taggings` joined to this account's `contacts` (🟠 1, 🟡 7).
    def contact_counts_by_title(titles)
      clean = Array(titles).map { |t| t.to_s.downcase }.uniq.compact_blank
      return {} if clean.empty?

      tag_rows = ActsAsTaggableOn::Tag.where(name: clean).pluck(:id, :name)
      return {} if tag_rows.empty?

      id_to_name = tag_rows.to_h
      counts_by_tag_id = tag_counts_relation(id_to_name.keys).count
      counts_by_tag_id.transform_keys { |tag_id| id_to_name[tag_id] }
    end

    # Exposed for EXPLAIN (ANALYZE, BUFFERS) verification in load specs (🟡 7).
    def tag_counts_relation(tag_ids)
      taggings_t = ActsAsTaggableOn::Tagging.arel_table
      contacts_t = ::Contact.arel_table
      join_node = taggings_t.join(contacts_t).on(
        contacts_t[:id].eq(taggings_t[:taggable_id])
                       .and(contacts_t[:account_id].eq(@account.id))
      ).join_sources

      ActsAsTaggableOn::Tagging
        .joins(join_node)
        .where(tag_id: tag_ids, taggable_type: 'Contact', context: 'labels')
        .group(:tag_id)
    end

    def serialize(label, contacts_count)
      {
        id: label.id,
        name: label.title,
        title: label.title,
        slug: label.title,
        color: label.color,
        description: label.description.to_s,
        contacts_count: contacts_count
      }
    end

    private

    def normalize_title(raw)
      raw.to_s.strip.downcase.gsub(/\s+/, '-')
    end

    def normalize_color(raw)
      str = raw.to_s.strip
      HEX_COLOR_REGEX.match?(str) ? str : '#1B2559'
    end

    def sync_conversation_label_create(label)
      return if Omni::ConversationLabel.for_account(@account.id).exists?(slug: label.title)

      pos = Omni::ConversationLabel.for_account(@account.id).maximum(:position).to_i + 1
      Omni::ConversationLabel.create(
        account: @account, title: label.title, slug: label.title, color: label.color, position: pos
      )
    end

    def sync_conversation_label_update(old_title, label)
      existing = Omni::ConversationLabel.for_account(@account.id).find_by(slug: old_title)
      existing&.update(title: label.title, slug: label.title, color: label.color)
    end

    def record_audit!(action, label_id, metadata)
      Omni::AuditLog.record!(
        action: action, actor_user_id: @user.id, account_id: @account.id,
        target_type: 'Label', target_id: label_id, metadata: metadata, request: @request
      )
    end
  end
end
