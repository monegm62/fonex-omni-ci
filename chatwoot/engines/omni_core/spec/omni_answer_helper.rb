# frozen_string_literal: true

# Answers of the API, saved for omni-web: its tests compare each file with the type the web app reads it as
# (omni-web/tests/server-answers.test.ts). A changed answer fails here until its file is written again:
#   SAVE_SERVER_ANSWERS=1 bundle exec rspec engines/omni_core/spec/requests/omni/api/v1/server_answers_spec.rb
module OmniAnswerHelper
  DIR = Omni::Engine.root.join('../../../omni-web/tests/server-answers')
  MOMENT = '2026-01-15T10:00:00Z'

  def expect_saved_answer(name, answer)
    file = DIR.join("#{name}.json")
    steady = JSON.parse(steady_answer(answer).to_json)
    if ENV['SAVE_SERVER_ANSWERS'] == '1'
      DIR.mkpath
      file.write("#{JSON.pretty_generate(steady)}\n")
    end
    expect(steady).to eq(JSON.parse(file.read))
  end

  private

  # What is another value in every run: ids, moments, tokens, addresses of files.
  def steady_answer(value, key = nil)
    case value
    when Hash then value.to_h { |k, v| [k, steady_answer(v, k.to_s)] }
    when Array then value.map { |v| steady_answer(v, key) }
    when Integer then key.to_s.match?(/(\A|_)(ids?|us)\z/) ? 1 : value
    when String then steady_text(value, key)
    else value
    end
  end

  def steady_text(text, key)
    return MOMENT if text.match?(/\A\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:\d\d)\z/)
    return 'https://files.example.com/photo.png' if text.include?('/rails/active_storage/')
    return '****0000' if key == 'hmac_token_masked'
    return '1,1,1,,' if key == 'cursor'
    return 'demo-verify-token' if key == 'webhook_verify_token'

    text.gsub(web_token, 'demo-website-token').gsub(%r{/channels/\d+/}, '/channels/1/')
  end
end
