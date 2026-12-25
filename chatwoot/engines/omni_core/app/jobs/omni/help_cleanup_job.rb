# frozen_string_literal: true

module Omni
  # Once a day: what readers leave behind is bounded, and pictures no article uses are removed.
  class HelpCleanupJob < ApplicationJob
    queue_as :housekeeping

    MISS_AGE = 90.days
    MISS_CAP = 5_000
    VOTE_CAP = 50_000
    BATCH = 1_000
    # Long enough for an article that is still being written.
    IMAGE_GRACE = 2.days
    IMAGE_KEYS = ('omnihelp'...'omnihelq')

    def perform
      delete_batched(Omni::HelpSearchMiss.where(last_at: ...MISS_AGE.ago))
      cap(Omni::HelpSearchMiss, { hits: :desc, last_at: :desc, id: :desc }, MISS_CAP)
      cap(Omni::HelpVote, { id: :desc }, VOTE_CAP)
      purge_unused_images
    end

    private

    def delete_batched(scope)
      model = scope.klass
      loop { break if model.where(id: scope.limit(BATCH).select(:id)).delete_all.zero? }
    end

    def cap(model, order, keep)
      model.group(:account_id).having('COUNT(*) > ?', keep).count.each_key do |account_id|
        delete_batched(model.where(account_id: account_id).order(order).offset(keep))
      end
    end

    def purge_unused_images
      used = {}
      ActiveStorage::Blob.where(key: IMAGE_KEYS, created_at: ...IMAGE_GRACE.ago).find_each do |blob|
        account_id = blob.metadata['omni_account_id']
        used[account_id] ||= used_image_ids(account_id)
        blob.purge unless used[account_id].include?(blob.id)
      end
    end

    # Every picture named by an article of the workspace or by one of its earlier versions.
    def used_image_ids(account_id)
      [Omni::HelpArticle, Omni::HelpArticleVersion].each_with_object(Set.new) do |model, ids|
        model.where(account_id: account_id).where('body_html LIKE ?', "%#{Omni::HelpHtml::IMAGE_PATH}%")
             .select(:id, :body_html).find_each do |row|
          row.body_html.scan(/#{Regexp.escape(Omni::HelpHtml::IMAGE_PATH)}([^"]+)/o) do |(token)|
            ids << Omni::HelpHtml.image_ids(token)&.last
          end
        end
      end
    end
  end
end
