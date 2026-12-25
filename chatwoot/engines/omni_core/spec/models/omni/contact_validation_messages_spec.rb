# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# The message was looked up when the class loaded, so it read "Translation missing".
RSpec.describe Contact do
  let(:account) { Account.create!(name: 'Acme Phone Demo') }

  def errors_for(attrs)
    contact = described_class.new(account: account, name: 'Demo', **attrs)
    contact.validate
    contact.errors.full_messages.join(', ')
  end

  it 'asks for the country code in English and in Arabic' do
    I18n.with_locale(:en) do
      expect(errors_for(phone_number: '01012345678')).to eq('Phone number must include the country code, for example +201XXXXXXXXX')
    end
    I18n.with_locale(:ar) do
      expect(errors_for(phone_number: '01012345678')).to include('يجب أن يتضمن كود الدولة، مثل +201XXXXXXXXX')
    end
  end

  it 'translates the e-mail message when it is read' do
    I18n.with_locale(:ar) { expect(errors_for(email: 'not-an-address')).to include('إيميل غير صالح') }
  end
end
