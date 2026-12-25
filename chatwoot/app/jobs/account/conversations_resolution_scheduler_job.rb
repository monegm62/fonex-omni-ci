class Account::ConversationsResolutionSchedulerJob < ApplicationJob
  queue_as :scheduled_jobs

  def perform
    Account.active.with_auto_resolve.find_each(batch_size: 100) do |account|
      # Fonex Omni: the time of a suspension does not count.
      resumed = Omni::CompanyStatus.resumed_at(account.id)
      next if resumed && resumed > account.auto_resolve_after.minutes.ago

      Conversations::ResolutionJob.perform_later(account: account)
    end
  end
end
Account::ConversationsResolutionSchedulerJob.prepend_mod_with('Account::ConversationsResolutionSchedulerJob')
