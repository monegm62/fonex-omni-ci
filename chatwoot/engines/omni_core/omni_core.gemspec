# frozen_string_literal: true

require_relative 'lib/omni_core/version'

Gem::Specification.new do |spec|
  spec.name        = 'omni_core'
  spec.version     = OmniCore::VERSION
  spec.authors     = ['Fonex Omni Engineering']
  spec.summary     = 'Fonex Omni core Rails engine mounted inside Chatwoot MIT edition.'
  spec.description = 'Keycloak OIDC mapping, RBAC, workspace branding, and audit logging under Omni::.'
  spec.license     = 'MIT'
  spec.metadata['rubygems_mfa_required'] = 'true'

  spec.files = Dir.chdir(File.expand_path(__dir__)) do
    Dir['{app,config,db,lib}/**/*', 'README.md']
  end

  spec.required_ruby_version = '>= 3.4.0'

  spec.add_dependency 'jwt', '>= 2.10'
  spec.add_dependency 'rails', '>= 7.0'
end
