# frozen_string_literal: true

module Omni
  # Reusable JWT authenticator for ActionCable WebSocket streams (`omni:monitor`, inbox events).
  module JwtConnection
    def authenticate_cable_jwt(token)
      claims = Omni::JwtVerifier.new.verify(token)
      user, identity = Omni::IdentityMapper.new.resolve!(claims)
      { user: user, identity: identity, role: identity.omni_role }
    end
  end
end
