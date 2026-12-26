# frozen_string_literal: true

module Omni
  # Puts a module of ours in front of a Chatwoot class. When a Chatwoot update renames or deletes a method we
  # replace, ours would simply never be called: the application does not start instead.
  module Patch
    class Missing < StandardError; end

    module_function

    # Every method of `mod` must exist in `target` already. One that is new there starts with `omni_`.
    def prepend!(target, mod)
      return if target < mod

      names = mod.instance_methods(false) + mod.private_instance_methods(false)
      gone = names.reject { |name| name.start_with?('omni_') || target.method_defined?(name) || target.private_method_defined?(name) }
      raise Missing, "#{target} has no #{gone.join(', ')} any more, which #{mod} replaces" if gone.any?

      target.prepend(mod)
    end
  end
end
