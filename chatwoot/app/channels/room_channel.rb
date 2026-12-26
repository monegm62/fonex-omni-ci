class RoomChannel < ApplicationCable::Channel
  include Omni::JwtConnection

  TOKEN_NEEDED_EVENT = 'room.token_needed'.freeze

  periodically :check_sign_in, every: 60.seconds

  def self.account_user_stream(account_id, user_id)
    "account_#{account_id}_user_#{user_id}"
  end

  # Fonex Omni: every open tab follows its person's state, also where no conversation is shown.
  def self.own_state_stream(pubsub_token)
    "#{pubsub_token}:state"
  end

  # Fonex Omni: the pubsub token never ends, so a person also shows the sign-in token of their browser.
  # They send it as data (#sign_in): the parameters of a channel are written to the log. Nothing is
  # streamed, and the subscription is not confirmed, before that token was checked.
  # Web chat visitors have no sign-in.
  def subscribed
    return open_room if params[:user_id].blank?
    return reject unless known_person?

    defer_subscription_confirmation!
    transmit({ event: TOKEN_NEEDED_EVENT, data: {} })
  end

  # The browser calls this when it is asked, and again with every renewed token.
  def sign_in(data)
    return if params[:user_id].blank?
    return end_room unless may_listen?(data['token'].to_s)

    @sign_in_token = data['token']
    return if @open

    open_room
    ensure_confirmation_sent
  end

  # Fonex Omni: the conversation this browser tab has open, or none.
  def look(data)
    return unless @open && @current_user.is_a?(User)

    stop_looking
    @looking_at = data['conversation_id'].to_i
    keep_looking
  end

  def unsubscribed
    stop_looking
  end

  def update_presence
    return unless @open

    update_subscription
    broadcast_presence
  end

  private

  def open_room
    # TODO: should we only do ensure stream  if current account is present?
    # for now going ahead with guard clauses in update_subscription and broadcast_presence
    current_user
    current_account
    @open = true
    ensure_stream
    update_subscription
    broadcast_presence
  end

  # Fonex Omni: an event is JSON already, and passing it on runs no code of ours. Rails would read it, write it
  # again and set up a whole request around it, for every one of 200 people.
  def worker_pool_stream_handler(broadcasting, user_handler, **)
    return super if user_handler

    start = "{\"identifier\":#{@identifier.to_json},\"message\":"
    ->(event) { connection.send(:websocket).transmit("#{start}#{event}}") }
  end

  def known_person?
    user = User.find_by(id: params[:user_id], pubsub_token: pubsub_token)
    # People of a suspended or closed company get no live stream.
    user.present? && user.accounts.active.exists?(id: params[:account_id])
  end

  def may_listen?(token)
    known_person? && authenticate_cable_jwt(token)[:user].id == params[:user_id].to_i
  rescue StandardError => e
    logger.warn("[RoomChannel] sign-in not accepted: #{e.class}")
    false
  end

  def check_sign_in
    keep_looking
    # A tab from before this check never sends a token: it reads its list again on this event.
    return transmit({ event: 'omni.conversation.changed', data: {} }) unless @sign_in_token

    Omni::JwtVerifier.new.verify(@sign_in_token)
  rescue Omni::JwtVerifier::VerificationError
    end_room
  end

  def keep_looking
    Omni::ChatViewers.add(@looking_at, @current_user.id, tab) if @looking_at.to_i.positive?
  end

  def stop_looking
    Omni::ChatViewers.remove(@looking_at, @current_user.id, tab) if @looking_at.to_i.positive?
    @looking_at = nil
  end

  def tab
    @tab ||= SecureRandom.hex(4)
  end

  # The browser gets a new token and subscribes again.
  def end_room
    reject
    reject_subscription
  end

  # No timer for each web chat visitor: there is nothing to check.
  def start_periodic_timers
    super if params[:user_id].present?
  end

  def broadcast_presence
    return if @current_account.blank?

    data = { account_id: @current_account.id, users: ::OnlineStatusTracker.get_available_users(@current_account.id) }
    if @current_user.is_a? User
      data[:contacts] = ::OnlineStatusTracker.get_available_contacts(@current_account.id)
      data[:work_preferences] = work_preferences
    end
    ActionCable.server.broadcast(pubsub_token, { event: 'presence.update', data: data })
  end

  def work_preferences
    @current_user.account_users.find_by!(account_id: @current_account.id).slice(:accepts_conversations, :accepts_calls)
  end

  def ensure_stream
    only_state = @current_user.is_a?(User) && params[:only] == 'state'
    stream_from(only_state ? self.class.own_state_stream(pubsub_token) : pubsub_token)
    return unless @current_account.present? && @current_user.is_a?(User)

    # Contact events carry phone and email: not for a Collaborator of this account (Fonex Omni).
    quiet = only_state || Omni::WorkspaceMembership.collaborator?(@current_account.id, @current_user.id)
    stream_from "account_#{@current_account.id}" unless quiet
    stream_from(self.class.account_user_stream(@current_account.id, @current_user.id)) { connection.close(reason: 'unauthorized') }
  end

  def update_subscription
    return if @current_account.blank?

    ::OnlineStatusTracker.update_presence(@current_account.id, @current_user.class.name, @current_user.id)
  end

  def pubsub_token
    @pubsub_token ||= params[:pubsub_token]
  end

  def current_user
    @current_user ||= if params[:user_id].blank?
                        ContactInbox.find_by!(pubsub_token: pubsub_token).contact
                      else
                        User.find_by!(pubsub_token: pubsub_token, id: params[:user_id])
                      end
  end

  def current_account
    return if current_user.blank?

    @current_account ||= if @current_user.is_a? Contact
                           @current_user.account
                         else
                           @current_user.accounts.find(params[:account_id])
                         end
  end
end
