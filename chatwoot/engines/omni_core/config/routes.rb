# frozen_string_literal: true

Omni::Engine.routes.draw do
  # Service-to-service API for omni-ai (Phase 7); never proxied to browsers.
  namespace :internal, defaults: { format: :json } do
    namespace :v1 do
      get 'workspace-access', to: 'workspace_access#show'
      get 'workspace-switches', to: 'workspace_switches#show'
      get 'workspace-state', to: 'workspace_states#show'
      post 'audit-logs', to: 'audit_logs#create'
      post 'ai_tools/:key', to: 'ai_tools#create'
      get 'ai_customers/:conversation_id', to: 'ai_customers#show'
      post 'ai_messages', to: 'ai_messages#create'
      post 'ai_notes', to: 'ai_messages#note'
      get 'ai_extraction/conversations', to: 'ai_extraction#conversations'
      get 'ai_evaluation/conversations', to: 'ai_evaluation#conversations'
      put 'conversation_insights/:conversation_id', to: 'ai_extraction#upsert_insight'
      get 'assist/conversations/:conversation_id', to: 'assist_conversations#show'
      get 'help_articles', to: 'help_articles#index'
      post 'conversation_visibility', to: 'conversation_visibility#create'
      get 'writing/conversations/:conversation_id', to: 'writing_conversations#show'
      get 'sentiment/conversations/:conversation_id', to: 'sentiment_conversations#show'
      put 'sentiment/conversations/:conversation_id', to: 'sentiment_conversations#update'
      get 'voice_notes/:message_id/audio', to: 'voice_notes#audio'
      put 'voice_notes/:message_id/transcript', to: 'voice_notes#transcript'
      # omni-flows (Phase 8, docs/phase-8-wire-contract.md)
      scope 'flows' do
        post 'messages', to: 'flows_messages#create'
        post 'release', to: 'flows_releases#create'
        post 'conversations', to: 'flows_conversations#create'
        post 'actions/:key', to: 'flows_actions#create'
        get 'lookups/:kind', to: 'flows_lookups#show'
        put 'workspace', to: 'flows_workspaces#update'
      end
    end
  end

  # The public help pages, published by nginx as /help/. No session: rate limits in Omni::RackAttack.
  scope 'help/:slug', module: 'api/v1', format: false do
    get '/', to: 'help_pages#index'
    get 'search', to: 'help_pages#search'
    get 'a/:id', to: 'help_pages#show'
    get 'a/:id/seen', to: 'help_views#show'
    post 'a/:id/vote', to: 'help_pages#vote'
  end

  # The public API, for keys only. While Omni::PublicApi::Access says no, these routes do not exist.
  # Every route is in config/public_api/openapi.yml, which also holds the permission and the fields.
  scope 'public/v1', module: 'api/public/v1', format: false, constraints: Omni::PublicApi::Access do
    constraints id: /\d{1,18}/ do
      get 'contacts', to: 'contacts#index'
      post 'contacts', to: 'contacts#create'
      post 'contacts/search', to: 'contacts#search'
      get 'contacts/:id', to: 'contacts#show'
      patch 'contacts/:id', to: 'contacts#update'
      put 'contacts/:id/labels', to: 'contacts#labels'
      get 'conversations', to: 'conversations#index'
      get 'conversations/:id', to: 'conversations#show'
      put 'conversations/:id/labels', to: 'conversations#labels'
      get 'conversations/:id/messages', to: 'messages#index'
      post 'conversations/:id/messages', to: 'messages#create'
      post 'conversations/:id/notes', to: 'notes#create'
      get 'tickets', to: 'tickets#index'
      post 'tickets', to: 'tickets#create'
      get 'tickets/:id', to: 'tickets#show'
      get 'labels', to: 'labels#index'
    end
    match '*path', to: 'base#unknown', via: :all
  end

  scope module: :api, defaults: { format: :json } do
    namespace :v1 do
      get 'health', to: 'health#show'
      get 'system-health', to: 'health#show'
      get 'me', to: 'me#show'
      patch 'me/preferences', to: 'me#update_preferences'
      # Phase 11 S2: the invited person's side. invitation-links is public: the token is the key.
      resources :my_invitations, path: 'me/invitations', only: %i[index] do
        post :claim, on: :collection
        member do
          post :accept
          post :reject
        end
      end
      post 'invitation-links/look', to: 'invitation_links#look'
      post 'invitation-links/open', to: 'invitation_links#open'
      post 'auth/logout', to: 'auth#logout'

      # Phase 11 S2: the installation owner above the workspaces, and the notice for everybody.
      scope 'installation' do
        get 'workspaces', to: 'installation_workspaces#index'
        post 'workspaces', to: 'installation_workspaces#create'
        patch 'workspaces/:id', to: 'installation_workspaces#update'
        post 'workspaces/:id/admin-invitations', to: 'installation_workspaces#invite_admin'
        put 'maintenance', to: 'installation_workspaces#update_maintenance'
        put 'support', to: 'installation_workspaces#update_support'
        get 'mail-server', to: 'installation_workspaces#mail_server'
        put 'mail-server', to: 'installation_workspaces#update_mail_server'
        post 'mail-server/test', to: 'installation_workspaces#test_mail_server'
        get 'licence', to: 'installation_workspaces#show_licence'
        put 'licence', to: 'installation_workspaces#update_licence'
        get 'message-cleanup', to: 'installation_workspaces#show_message_cleanup'
        put 'message-cleanup', to: 'installation_workspaces#update_message_cleanup'
        get 'backup', to: 'installation_workspaces#show_backup'
        put 'backup/place', to: 'installation_workspaces#update_backup_place'
        post 'backup/place/test', to: 'installation_workspaces#test_backup_place'
        put 'backup/place/host', to: 'installation_workspaces#confirm_backup_host'
        put 'backup/emails', to: 'installation_workspaces#update_backup_emails'
        post 'backup/emails/test', to: 'installation_workspaces#test_backup_alert'
        put 'backup/password', to: 'installation_workspaces#update_backup_password'
      end
      get 'maintenance', to: 'maintenance#show'

      resources :workspaces, only: %i[index] do
        member do
          patch :branding
          patch :timezone, to: 'workspaces#update_timezone'
          patch 'not-ready-thresholds', to: 'workspaces#update_not_ready_thresholds'
          patch 'csat-goal', to: 'workspaces#update_csat_goal'
        end
      end

      resources :audit_logs, path: 'audit-logs', only: %i[index] do
        collection do
          get :export
        end
      end

      # Phase 11 S1: member id in the path is the user_id.
      resources :members, only: %i[index update destroy]
      resources :invitations, only: %i[index create update destroy] do
        post :resend, on: :member
      end

      # Export and erase of one person's data, and the legal hold of a contact.
      resources :privacy_requests, path: 'privacy-requests', only: %i[index create] do
        get :subject, on: :collection
        get :subjects, on: :collection
        get :holds, on: :collection
        member do
          get :download
          post :retry
        end
      end
      put 'privacy-holds/:contact_id', to: 'privacy_requests#hold'
      delete 'privacy-holds/:contact_id', to: 'privacy_requests#release'
      # How long the company keeps its messages.
      get 'message-retention', to: 'message_retention#show'
      get 'message-retention/preview', to: 'message_retention#preview'
      put 'message-retention', to: 'message_retention#update'
      delete 'message-retention/pending', to: 'message_retention#take_back'

      # Phase 11 B2: workspace capacity switch and default limit.
      get 'capacity-settings', to: 'capacity_settings#show'
      put 'capacity-settings', to: 'capacity_settings#update'
      get 'mail-server', to: 'mail_server#mail_server'
      put 'mail-server', to: 'mail_server#update_mail_server'
      post 'mail-server/test', to: 'mail_server#test_mail_server'

      # Phase 11 P11.3: business profile, logo, and workspace working hours.
      get 'business-info', to: 'business_info#show'
      put 'business-info', to: 'business_info#update'
      post 'business-info/logo', to: 'business_info#upload_logo'
      get 'business-info/logo', to: 'business_info#logo'

      resources :channels, only: %i[index show create update destroy] do
        collection do
          get :health
        end
        member do
          post :rotate_hmac, path: 'rotate-hmac'
          post :sync_templates, path: 'sync-templates'
          post :subscribe_webhook, path: 'subscribe-webhook'
          get :messaging_limit, path: 'messaging-limit', to: 'inbox_messages#messaging_limit'
          get :comments
          get :templates, to: 'inbox_messages#channel_templates'
          get :catalogue, to: 'catalogues#show'
          put :catalogue, to: 'catalogues#connect'
          patch :catalogue, to: 'catalogues#update'
          delete :catalogue, to: 'catalogues#destroy'
        end
      end

      post 'campaigns/audience-uploads', to: 'campaign_audience_uploads#create'
      get 'campaigns', to: 'campaigns#index'
      post 'campaigns', to: 'campaigns#create'
      get 'campaigns/:id', to: 'campaigns#show'
      get 'campaigns/:id/recipients', to: 'campaigns#recipients'
      post 'campaigns/:id/cancel', to: 'campaigns#cancel'
      post 'campaigns/:id/resume', to: 'campaigns#resume'
      put 'campaign-opt-outs', to: 'campaign_opt_outs#update'
      delete 'campaign-recipients/by-number', to: 'campaign_recipients#destroy_by_number'

      resources :social_comments, path: 'social-comments', only: %i[destroy] do
        member do
          post :reply
          post :reply_dm, path: 'reply-dm'
          post :toggle_hide, path: 'toggle-hide'
        end
      end

      get 'comment-rules/runs', to: 'comment_rules#runs'
      get 'comment-rules/posts', to: 'comment_rules#posts'
      post 'comment-rules/posts', to: 'comment_rules#resolve_post'
      resources :comment_rules, path: 'comment-rules', only: %i[index create update destroy]
      get 'channels/:channel_id/muted-posts', to: 'muted_posts#index'
      post 'channels/:channel_id/muted-posts', to: 'muted_posts#create'
      delete 'channels/:channel_id/muted-posts/:id', to: 'muted_posts#destroy'
      post 'inbox/conversations/:conversation_id/mute-post', to: 'muted_posts#create'
      delete 'inbox/conversations/:conversation_id/mute-post', to: 'muted_posts#destroy'

      # Messages for store events. The webhook address is public: the platform's signature is the proof.
      post 'webhooks/stores/:token', to: 'store_webhooks#receive'
      scope 'store-events' do
        get '/', to: 'store_events#show'
        get 'log', to: 'store_events#log'
        post 'test', to: 'store_events#test'
        post 'connections', to: 'store_events#create_connection'
        patch 'connections/:id', to: 'store_events#update_connection'
        delete 'connections/:id', to: 'store_events#destroy_connection'
        post 'cancel-queued', to: 'store_events#cancel_queued'
        post 'connections/:id/secret', to: 'store_events#renew_secret'
        put 'rules/:event_type', to: 'store_events#update_rule'
      end

      get 'language-settings', to: 'language_settings#show'
      patch 'language-settings', to: 'language_settings#update'

      resources :workgroups, only: %i[index show create update destroy]
      get 'workgroups/:id/hours', to: 'workgroup_hours#show'
      put 'workgroups/:id/hours', to: 'workgroup_hours#update'
      get 'workspace-members', to: 'workgroups#workspace_members'

      get 'routing-rules', to: 'routing#rules_index'
      post 'routing-rules', to: 'routing#rules_create'
      patch 'routing-rules/:id', to: 'routing#rules_update'
      delete 'routing-rules/:id', to: 'routing#rules_destroy'
      get 'queue-entries', to: 'routing#queue_index'
      post 'routing/dispatch', to: 'routing#dispatch_now'

      get 'agent-state', to: 'agent_states#show_me'
      patch 'agent-state', to: 'agent_states#update_me'
      post 'agent-state/heartbeat', to: 'agent_states#heartbeat'
      get 'agent-states', to: 'agent_states#index'
      post 'agent-states/:user_id/set-offline', to: 'agent_states#set_offline'
      get 'agent-state-logs', to: 'agent_states#logs'

      scope 'monitor' do
        get 'overview', to: 'monitor#overview'
        get 'workgroups', to: 'monitor#workgroups'
        get 'members', to: 'monitor#members'
        get 'interactions', to: 'monitor#interactions'
        post 'interactions/:id/resolve', to: 'monitor#resolve_interaction'
        post 'interactions/:id/transfer', to: 'monitor#transfer_interaction'
      end

      get 'livechat-settings', to: 'livechat_settings#show'
      patch 'livechat-settings', to: 'livechat_settings#update'
      post 'livechat-settings/not-ready-reasons', to: 'livechat_settings#create_reason'
      delete 'livechat-settings/not-ready-reasons/:id', to: 'livechat_settings#destroy_reason'
      post 'livechat-settings/labels', to: 'livechat_settings#create_label'
      delete 'livechat-settings/labels/:id', to: 'livechat_settings#destroy_label'

      get 'webhooks/meta/comments', to: 'meta_webhooks#verify'
      post 'webhooks/meta/comments', to: 'meta_webhooks#receive'

      get 'mentions', to: 'mentions#index'
      post 'mentions/read', to: 'mentions#read'

      scope 'inbox' do
        get 'conversations', to: 'inbox_conversations#index'
        get 'conversations/:id', to: 'inbox_conversations#show'
        post 'conversations/:id/join', to: 'inbox_conversations#join'
        post 'conversations/:id/transfer', to: 'inbox_conversations#transfer'
        get 'conversations/:id/transfer-agents', to: 'inbox_conversations#transfer_agents'
        post 'conversations/:id/snooze', to: 'inbox_conversations#snooze'
        post 'conversations/:id/unsnooze', to: 'inbox_conversations#unsnooze'
        post 'conversations/:id/resolve', to: 'inbox_conversations#resolve'
        post 'conversations/:id/reopen', to: 'inbox_conversations#reopen'
        put 'conversations/:id/labels', to: 'inbox_conversations#update_labels'
        put 'conversations/:id/sentiment', to: 'inbox_conversations#update_sentiment'
        post 'conversations/:id/mark-read', to: 'inbox_conversations#mark_read'
        post 'conversations/:id/macros/:macro_id/run', to: 'macros#run'
        get 'conversations/:id/export', to: 'inbox_conversation_meta#export'
        get 'conversations/:id/troubleshoot', to: 'inbox_conversation_meta#troubleshoot'
        get 'conversations/:id/flows-audit', to: 'inbox_conversation_meta#flows_audit'
        get 'conversations/:id/flow-runs/:run_id', to: 'inbox_conversation_meta#flow_run'
        get 'conversations/:id/sessions', to: 'inbox_conversation_meta#sessions'
        get 'conversations/:id/attachments', to: 'inbox_conversation_meta#attachments'
        patch 'conversations/:id/contact', to: 'inbox_conversation_meta#update_contact'
        post 'conversations/:id/messages', to: 'inbox_messages#create'
        post 'conversations/:id/typing', to: 'inbox_messages#typing'
        get 'conversations/:id/mentionable-members', to: 'inbox_messages#mentionable_members'
        post 'conversations/:id/messages/:message_id/retry-attachment', to: 'inbox_messages#retry_attachment'
        post 'conversations/:id/templates', to: 'inbox_messages#send_template'
        get 'conversations/:id/products', to: 'catalogues#products'
        post 'conversations/:id/products', to: 'catalogues#send_products'
        post 'outbound/email', to: 'inbox_messages#outbound_email'
        post 'outbound/whatsapp-template', to: 'inbox_messages#outbound_template'
      end

      get 'tickets/options', to: 'tickets#options'
      get 'tickets/export', to: 'tickets#export'
      post 'tickets/uploads', to: 'tickets#upload'
      get 'tickets/saved-filters', to: 'ticket_saved_filters#index'
      post 'tickets/saved-filters', to: 'ticket_saved_filters#create'
      patch 'tickets/saved-filters/:id', to: 'ticket_saved_filters#update'
      delete 'tickets/saved-filters/:id', to: 'ticket_saved_filters#destroy'
      resources :tickets, only: %i[index show create update destroy] do
        member do
          post :attachments, to: 'tickets#create_attachments'
          delete 'attachments/:attachment_id', to: 'tickets#destroy_attachment'
        end
      end

      get 'contacts/export', to: 'contacts#export'
      post 'contacts/import', to: 'contacts#import'
      get 'contacts/imports/:id', to: 'contacts#show_import'
      resources :contacts, only: %i[index show create update destroy] do
        member do
          post :notes, to: 'contacts#create_note'
          get :marketing, to: 'contact_marketing#show'
          put :marketing, to: 'contact_marketing#update'
          delete 'notes/:note_id', to: 'contacts#destroy_note'
          get :duplicates, to: 'contact_merges#duplicates'
          post 'duplicates/reject', to: 'contact_merges#reject'
          get 'merge-preview', to: 'contact_merges#preview'
          post :merge, to: 'contact_merges#create'
        end
      end
      resources :contact_tags, path: 'contact-tags', only: %i[index create update destroy]

      get 'faqs/export', to: 'faqs#export'
      post 'faqs/import', to: 'faqs#import'
      resources :faqs, only: %i[index show create update destroy]

      resources :custom_field_templates, path: 'custom-field-templates', only: %i[index show create update destroy]

      resources :canned_responses, path: 'canned-responses', only: %i[index create update destroy]

      get 'sla', to: 'sla#show'
      put 'sla/settings', to: 'sla#update_settings'
      put 'sla/order', to: 'sla#reorder'
      post 'sla/policies', to: 'sla#create'
      patch 'sla/policies/:id', to: 'sla#update'
      delete 'sla/policies/:id', to: 'sla#destroy'

      # Admin: the public API's switch, its keys and the outgoing webhooks.
      get 'public-api', to: 'public_api#show'
      put 'public-api/settings', to: 'public_api#update_settings'
      get 'public-api/openapi', to: 'public_api#openapi'
      post 'public-api/keys', to: 'api_keys#create'
      delete 'public-api/keys/:id', to: 'api_keys#destroy'
      post 'public-api/webhooks', to: 'webhook_endpoints#create'
      patch 'public-api/webhooks/:id', to: 'webhook_endpoints#update'
      delete 'public-api/webhooks/:id', to: 'webhook_endpoints#destroy'
      post 'public-api/webhooks/:id/rotate-secret', to: 'webhook_endpoints#rotate_secret'
      post 'public-api/webhooks/:id/test', to: 'webhook_endpoints#test'
      get 'public-api/webhooks/:id/deliveries', to: 'webhook_endpoints#deliveries'

      get 'macros/options', to: 'macros#options'
      resources :macros, only: %i[index create update destroy]

      scope 'reports' do
        get 'catalog', to: 'reports#catalog'
        get 'home-summary', to: 'reports#home_summary'
        get 'live-performance', to: 'reports#live_performance'
        get 'historical-performance', to: 'reports#historical_performance'
        get 'csat', to: 'reports#csat'
        get 'agents-adherence', to: 'reports#agents_adherence'
        get 'text-search', to: 'reports#text_search'
        get 'sales-insights', to: 'reports#sales_insights'
        get 'conversations-labels', to: 'reports#conversations_labels'
        get 'ads', to: 'reports#ads'
        get 'agents/activity', to: 'reports#agents_activity'
        get 'agents/performance', to: 'reports#agents_performance'
        get 'sla', to: 'reports#sla'
        get ':slug/export', to: 'reports#export'
        post 'sales-api-key', to: 'reports#rotate_sales_api_key'

        get 'shifts', to: 'report_shifts#index'
        post 'shifts', to: 'report_shifts#create'
        patch 'shifts/:id', to: 'report_shifts#update'
        delete 'shifts/:id', to: 'report_shifts#destroy'
        get 'shift-schedules', to: 'report_shifts#schedules'
        post 'shift-schedules', to: 'report_shifts#create_schedule'
        delete 'shift-schedules/:id', to: 'report_shifts#destroy_schedule'
      end

      post 'sales-orders', to: 'sales_orders#create'
      # The e-mail survey page: no login, the signed token in the link is the authority.
      get 'csat-survey', to: 'csat_survey#show'
      post 'csat-survey', to: 'csat_survey#update'
      patch 'conversation-insights/:conversation_id', to: 'conversation_insights#update'

      get 'push-subscriptions/vapid-key', to: 'push_subscriptions#vapid_key'
      post 'push-subscriptions', to: 'push_subscriptions#create'
      delete 'push-subscriptions', to: 'push_subscriptions#destroy'

      # Help centre: the agents' API and images by signed address.
      get 'help-center', to: 'help_center#show'
      patch 'help-center', to: 'help_center#update'
      get 'help-reports', to: 'help_center#reports'
      resources :help_categories, path: 'help-categories', only: %i[index create update destroy]
      post 'help-articles/images', to: 'help_articles#upload_image'
      post 'help-articles/from-faq', to: 'help_articles#from_faq'
      resources :help_articles, path: 'help-articles', only: %i[index show create update destroy] do
        member do
          get :versions
          post 'versions/:version_id/restore', to: 'help_articles#restore'
        end
      end
      get 'help-images/:token', to: 'help_images#show', format: false

      scope 'widget/:website_token' do
        get 'config', to: 'widget#show_config'
        post 'sessions', to: 'widget#create_session'
        get 'messages', to: 'widget#messages'
        post 'messages', to: 'widget#create_message'
        post 'csat/:message_id', to: 'widget#answer_csat'
        post 'csat/:message_id/agent', to: 'widget#ask_for_agent'
      end
    end
  end
end
