# frozen_string_literal: true

require 'tempfile'
require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — help centre', type: :request do
  let!(:workspace) { Account.create!(name: 'Help WS') }
  let!(:other) { Account.create!(name: 'Other Help WS') }
  let(:png) { "\x89PNG\r\n\x1a\n".b + ('0' * 32).b }
  let(:supervisor) { person('supervisor') }
  let(:admin) { person('admin') }
  let(:agent) { person('agent') }

  around do |example|
    previous = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = previous
  end

  def person(role)
    token = OmniJwtTestHelper.build_token('sub' => "sub-help-#{role}", 'email' => "help.#{role}@demo.local",
                                          'name' => "Writer #{role}", 'omni_roles' => ["omni_#{role}"])
    headers = { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => workspace.id.to_s }
    get '/api/omni/v1/me', headers: headers
    headers
  end

  def write(attrs = {})
    post '/api/omni/v1/help-articles',
         params: { title: 'Returns', body_html: '<p>Send it back within 14 days.</p>', language: 'en' }.merge(attrs),
         headers: supervisor, as: :json
    expect(response).to have_http_status(:created)
    response.parsed_body['article']
  end

  def publish(attrs = {})
    write({ status: 'published', audience: 'public' }.merge(attrs))
  end

  def open_center(slug = 'acme-help')
    patch '/api/omni/v1/help-center', params: { enabled: true, slug: slug }, headers: admin, as: :json
    expect(response).to have_http_status(:ok)
  end

  describe 'the body' do
    it 'keeps only the allow list' do
      dirty = '<h1 style="color:red" onclick="x()">Title</h1><script>alert(1)</script><iframe src="https://e.test"></iframe>' \
              '<p class="a">Hi <span>there</span></p><a href="javascript:alert(1)">bad</a><a href="https://e.test/v">video</a>' \
              '<img src="https://e.test/x.png"><img src="/api/omni/v1/help-images/forged" onerror="x()"><svg><a>s</a></svg>' \
              '<form action="/x"><input></form><style>p{}</style>'
      body = write(body_html: dirty)['body_html']

      expect(body).to eq('<h2>Title</h2><p>Hi there</p><a>bad</a>' \
                         '<a href="https://e.test/v" rel="noopener noreferrer nofollow" target="_blank">video</a>')
    end

    it 'keeps an image uploaded by this workspace only' do
      post '/api/omni/v1/help-articles/images', params: { file: upload(png, 'a.png') }, headers: supervisor
      expect(response).to have_http_status(:created)
      url = response.parsed_body['url']

      expect(write(body_html: "<p><img src=\"#{url}\" alt=\"box\"></p>")['body_html']).to include(url)
      expect(Omni::HelpHtml.clean("<img src=\"#{url}\">", other.id)).to eq('')

      get url
      expect(response).to have_http_status(:ok)
      expect(response.content_type).to eq('image/png')
    end

    it 'refuses other files and big ones' do
      post '/api/omni/v1/help-articles/images', params: { file: upload('<svg onload=x>', 'a.png') }, headers: supervisor
      expect(response).to have_http_status(:unprocessable_entity)
      post '/api/omni/v1/help-articles/images', params: { file: upload(png + ('0' * (2 * 1024 * 1024)).b, 'b.png') },
                                                headers: supervisor
      expect(response).to have_http_status(:unprocessable_entity)
    end

    def upload(bytes, name)
      file = Tempfile.new([name, '.png'])
      file.binmode
      file.write(bytes)
      file.rewind
      Rack::Test::UploadedFile.new(file.path, 'image/png', true, original_filename: name)
    end
  end

  describe 'the team' do
    it 'lets agents read published articles, not drafts, and write nothing' do
      draft = write(title: 'Draft one')
      live = write(title: 'Live one', status: 'published')

      get '/api/omni/v1/help-articles', headers: agent
      expect(response.parsed_body['articles'].map { |a| a['id'] }).to eq([live['id']])
      get "/api/omni/v1/help-articles/#{draft['id']}", headers: agent
      expect(response).to have_http_status(:not_found)
      post '/api/omni/v1/help-articles', params: { title: 'No' }, headers: agent, as: :json
      expect(response).to have_http_status(:forbidden)
    end

    it 'keeps earlier versions, restores one and audits it' do
      article = write
      patch "/api/omni/v1/help-articles/#{article['id']}", params: { body_html: '<p>Changed</p>' }, headers: supervisor, as: :json
      get "/api/omni/v1/help-articles/#{article['id']}/versions", headers: supervisor
      version = response.parsed_body['versions'].sole
      expect(version['body_html']).to include('14 days')

      post "/api/omni/v1/help-articles/#{article['id']}/versions/#{version['id']}/restore", headers: supervisor
      expect(response.parsed_body.dig('article', 'body_html')).to include('14 days')
      expect(Omni::AuditLog.where(account_id: workspace.id).pluck(:action))
        .to include('help_article.created', 'help_article.updated', 'help_article.restored')
    end

    it 'links the two languages and finds Arabic words however they are typed' do
      english = write
      arabic = write(title: 'سياسة الإرجاع', body_html: '<p>خلال ١٤ يوما</p>', language: 'ar', translation_of_id: english['id'])
      expect(arabic['translations'].map { |t| t['id'] }).to eq([english['id']])

      get '/api/omni/v1/help-articles', params: { q: 'الارجاع' }, headers: supervisor
      expect(response.parsed_body['articles'].map { |a| a['id'] }).to eq([arabic['id']])
    end

    it 'makes a draft for the team from an FAQ entry' do
      faq = Omni::Faq.create!(account: workspace, language: 'en', title: 'Hours?', answer: "9 to 5\n\n<b>no tags</b>")
      post '/api/omni/v1/help-articles/from-faq', params: { faq_id: faq.id }, headers: supervisor, as: :json

      expect(response.parsed_body['article']).to include('status' => 'draft', 'audience' => 'internal', 'title' => 'Hours?')
      expect(response.parsed_body.dig('article', 'body_html')).to eq('<p>9 to 5</p><p>&lt;b&gt;no tags&lt;/b&gt;</p>')
    end

    it 'never opens another workspace article' do
      foreign = Omni::HelpArticle.create!(account_id: other.id, language: 'en', title: 'Theirs', status: 'published')
      get "/api/omni/v1/help-articles/#{foreign.id}", headers: supervisor
      expect(response).to have_http_status(:not_found)
      category = Omni::HelpCategory.create!(account_id: other.id, name: 'Theirs')
      post '/api/omni/v1/help-articles', params: { title: 'x', category_id: category.id }, headers: supervisor, as: :json
      expect(response).to have_http_status(:unprocessable_entity)
    end
  end

  describe 'the public page' do
    before { Redis::Alfred.with { |conn| conn.del(Omni::HelpViews::KEY) } }

    it 'searches through the index, by the beginning of each word' do
      open_center
      publish(title: 'Returns')
      get '/api/omni/help/acme-help/search', params: { q: "retu 14 ' ) & |" }
      expect(response.body).to include('>Returns</a>')

      connection = Omni::HelpArticle.connection
      connection.execute('SET LOCAL enable_seqscan = off')
      connection.execute('SET LOCAL enable_indexscan = off')
      plan = connection.select_values("EXPLAIN #{Omni::HelpArticle.search('retu').to_sql}").join
      expect(plan).to include('idx_omni_help_articles_search')
    end

    it 'is Off until an Admin turns it on' do
      article = publish
      patch '/api/omni/v1/help-center', params: { slug: 'acme-help' }, headers: admin, as: :json
      get "/api/omni/help/acme-help/a/#{article['id']}"
      expect(response).to have_http_status(:not_found)
      patch '/api/omni/v1/help-center', params: { enabled: true }, headers: supervisor, as: :json
      expect(response).to have_http_status(:forbidden)
    end

    it 'shows only published articles for customers, of its own workspace' do
      open_center
      shown = publish(title: 'Shown')
      hidden = [write(title: 'Team only', status: 'published'), write(title: 'Draft', audience: 'public')].map { |a| a['id'] }
      foreign = Omni::HelpArticle.create!(account_id: other.id, language: 'en', title: 'Theirs', status: 'published',
                                          audience: 'public')

      get '/api/omni/help/acme-help'
      expect(response.body).to include('Shown')
      expect(response.body).not_to include('Team only', 'Draft', 'Theirs')
      (hidden + [foreign.id, 0]).each do |id|
        get "/api/omni/help/acme-help/a/#{id}"
        expect(response).to have_http_status(:not_found)
        post "/api/omni/help/acme-help/a/#{id}/vote", params: { helpful: 'yes' }
        expect(response).to have_http_status(:not_found)
      end
      expect(Omni::HelpVote.count).to eq(0)

      get "/api/omni/help/acme-help/a/#{shown['id']}"
      expect(response.body).to include('within 14 days', "/help/acme-help/a/#{shown['id']}/seen")
      expect(response.body).not_to include('Writer', 'demo.local', '<script')
      policy = response.headers['Content-Security-Policy']
      expect(policy).to include("default-src 'none'")
      expect(policy).not_to include('unsafe-inline', 'script-src')
      expect(response.headers['Cache-Control']).to include('public')
    end

    it 'reads right to left in Arabic and links the other language' do
      open_center
      english = publish
      arabic = publish(title: 'الإرجاع', language: 'ar', translation_of_id: english['id'])

      get "/api/omni/help/acme-help/a/#{arabic['id']}"
      expect(response.body).to include('dir="rtl"', "/help/acme-help/a/#{english['id']}", 'هل كان هذا المقال مفيدًا؟')
    end

    it 'can be read in any company colour, and names itself on every page' do
      open_center
      publish(title: 'Returns')
      Omni::WorkspaceSetting.find_or_create_by!(account_id: workspace.id).update!(branding: { 'primary_color' => '#FFD54A' })

      get '/api/omni/help/acme-help'
      expect(response.body).to include('header{background:#FFD54A;color:#131B45', '<h1 class="unseen">')
      link = response.body[/[^-\w]a\{color:(#\h{6})/, 1]
      expect(Omni::ReadableColour.contrast(link, '#F8FAFC')).to be >= 4.5
      get '/api/omni/help/acme-help/search', params: { q: 'returns', lang: 'ar' }
      expect(response.body).to include('<h1 class="unseen">البحث في المقالات</h1>', 'Tahoma')
    end

    it 'counts views, votes and searches without a result for the reports' do
      open_center
      article = publish
      get "/api/omni/help/acme-help/a/#{article['id']}"
      post "/api/omni/help/acme-help/a/#{article['id']}/vote", params: { helpful: 'no', comment: 'Too short' }
      expect(response).to have_http_status(:see_other)
      get '/api/omni/help/acme-help/search', params: { q: 'refund to me@example.test 0100 123 4567' }
      get "/api/omni/help/acme-help/a/#{article['id']}/seen"
      expect(response.headers['Cache-Control']).to eq('no-store')
      get '/api/omni/help/acme-help/a/999999999/seen'
      expect(Omni::HelpArticle.find(article['id']).views).to eq(0)
      Omni::HelpViewsFlushJob.perform_now

      get '/api/omni/v1/help-reports', headers: supervisor
      expect(response.parsed_body['articles'].sole).to include('views' => 1, 'helpful' => 0, 'not_helpful' => 1)
      expect(response.parsed_body['searches'].sole).to include('query' => 'refund to # #', 'source' => 'public')
      expect(response.parsed_body['comments'].sole['comment']).to eq('Too short')
    end

    it 'limits searching and voting per address' do
      open_center
      store = Rack::Attack.cache.store
      Rack::Attack.cache.store = ActiveSupport::Cache::MemoryStore.new
      was = Rack::Attack.enabled
      Rack::Attack.enabled = true
      ENV['OMNI_RATE_LIMIT_HELP_SEARCH'] = '2'
      statuses = Array.new(3) do
        get '/api/omni/help/acme-help/search', params: { q: 'x' }, env: { 'REMOTE_ADDR' => '203.0.113.9' }
        response.status
      end
      expect(statuses).to eq([200, 200, 429])
    ensure
      ENV.delete('OMNI_RATE_LIMIT_HELP_SEARCH')
      Rack::Attack.cache.store = store if store
      Rack::Attack.enabled = was unless was.nil?
    end

    it 'tells the web chat the address only while it is on' do
      expect(Omni::HelpCenter.for(workspace.id).path).to be_nil
      open_center
      expect(Omni::HelpCenter.for(workspace.id).path).to eq('/help/acme-help')
    end
  end

  describe 'under attack and at size' do
    before { Redis::Alfred.with { |conn| conn.del(Omni::HelpViews::KEY, 'omni:help:misses') } }

    # Rails reads the body of a GET into params, but the cache key is only the address.
    def get_with_body(path, body)
      get path, env: { 'rack.input' => StringIO.new(body), 'CONTENT_TYPE' => 'application/x-www-form-urlencoded',
                       'CONTENT_LENGTH' => body.bytesize.to_s }
    end

    it 'ignores what a visitor puts in the body of a GET' do
      open_center
      article = publish
      get_with_body '/api/omni/help/acme-help', 'lang=ar'
      expect(response.body).to include('dir="ltr"')
      get_with_body "/api/omni/help/acme-help/a/#{article['id']}", 'thanks=1'
      expect(response.body).to include("/a/#{article['id']}/seen", '<form method="post"')
      get_with_body '/api/omni/help/acme-help/search', 'q=Returns'
      expect(response.body).not_to include('>Returns</a>')
    end

    it 'lets a shared cache replace an old copy with a 404' do
      open_center
      get '/api/omni/help/acme-help/a/999999999'
      expect(response).to have_http_status(:not_found)
      expect(response.headers['Cache-Control']).to include('public', 'max-age=10')
    end

    it 'hides the page of a suspended company' do
      open_center
      workspace.update!(status: :suspended)
      get '/api/omni/help/acme-help'
      expect(response).to have_http_status(:not_found)
    end

    it 'searches and stores a vote with a zero byte in the text' do
      open_center
      article = publish
      get '/api/omni/help/acme-help/search?q=abc%00def'
      expect(response).to have_http_status(:ok)
      post "/api/omni/help/acme-help/a/#{article['id']}/vote", params: { helpful: 'no', comment: "a\u0000b" }
      expect(response).to have_http_status(:see_other)
    end

    it 'limits votes per address' do
      open_center
      article = publish
      store = Rack::Attack.cache.store
      Rack::Attack.cache.store = ActiveSupport::Cache::MemoryStore.new
      was = Rack::Attack.enabled
      Rack::Attack.enabled = true
      ENV['OMNI_RATE_LIMIT_HELP_VOTES'] = '2'
      statuses = Array.new(3) do
        post "/api/omni/help/acme-help/a/#{article['id']}/vote", params: { helpful: 'yes' }, env: { 'REMOTE_ADDR' => '203.0.113.10' }
        response.status
      end
      expect(statuses).to eq([303, 303, 429])
    ensure
      ENV.delete('OMNI_RATE_LIMIT_HELP_VOTES')
      Rack::Attack.cache.store = store if store
      Rack::Attack.enabled = was unless was.nil?
    end

    it 'writes nothing to the database while a visitor searches' do
      open_center
      2.times { get '/api/omni/help/acme-help/search', params: { q: 'warranty' } }
      expect(Omni::HelpSearchMiss.count).to eq(0)
      Omni::HelpViewsFlushJob.perform_now
      expect(Omni::HelpSearchMiss.sole).to have_attributes(query: 'warranty', hits: 2, source: 'public')
    end

    it 'counts the votes of the listed articles only' do
      publish
      seen = []
      spy = ->(*, payload) { seen << payload[:sql] if payload[:sql].include?('help_votes') && payload[:sql].include?('COUNT') }
      ActiveSupport::Notifications.subscribed(spy, 'sql.active_record') do
        get '/api/omni/v1/help-reports', headers: supervisor
      end
      expect(seen.sole).to match(/WHERE .*"article_id" (=|IN)/)
    end

    it 'keeps searches and votes within 90 days and a cap per workspace' do
      article = publish
      stub_const('Omni::HelpCleanupJob::MISS_CAP', 2)
      stub_const('Omni::HelpCleanupJob::VOTE_CAP', 2)
      miss = lambda do |account, query, hits, at|
        Omni::HelpSearchMiss.create!(account_id: account.id, source: 'public', query: query, hits: hits, last_at: at)
      end
      miss.call(workspace, 'old', 99, 91.days.ago)
      %w[one two three].each_with_index { |query, i| miss.call(workspace, query, i + 1, Time.current) }
      miss.call(other, 'theirs', 1, Time.current)
      votes = Array.new(3) { Omni::HelpVote.create!(account_id: workspace.id, article_id: article['id'], helpful: true) }

      Omni::HelpCleanupJob.perform_now

      expect(Omni::HelpSearchMiss.pluck(:query)).to contain_exactly('two', 'three', 'theirs')
      expect(Omni::HelpVote.order(:id).pluck(:id)).to eq(votes.last(2).map(&:id))
      expect(Omni::HelpSearchMiss.connection.indexes('omni.help_search_misses').map(&:name)).to include('idx_omni_help_misses_top')
      expect(Omni::CronSchedule.schedule_hash.values.map { |entry| entry['class'] }).to include('Omni::HelpCleanupJob')
    end

    it 'purges images that no article or earlier version uses' do
      upload = lambda do
        file = Tempfile.new(['i', '.png'])
        file.binmode
        file.write(png)
        file.rewind
        post '/api/omni/v1/help-articles/images',
             params: { file: Rack::Test::UploadedFile.new(file.path, 'image/png', true) }, headers: supervisor
        [response.parsed_body['url'], ActiveStorage::Blob.order(:id).last]
      end
      used_url, used = upload.call
      old_url, earlier = upload.call
      _, unused = upload.call
      article = write(body_html: "<img src=\"#{old_url}\">")
      patch "/api/omni/v1/help-articles/#{article['id']}", params: { body_html: "<img src=\"#{used_url}\">" },
                                                           headers: supervisor, as: :json
      _, fresh = upload.call
      ActiveStorage::Blob.where(id: [used, earlier, unused].map(&:id)).update_all(created_at: 3.days.ago)

      Omni::HelpCleanupJob.perform_now

      expect(ActiveStorage::Blob.where(id: [used, earlier, unused, fresh].map(&:id)).ids)
        .to contain_exactly(used.id, earlier.id, fresh.id)
    end

    it 'pages the public list instead of stopping silently' do
      open_center
      %w[Alpha Beta Gamma].each { |title| publish(title: title) }
      stub_const('Omni::Api::V1::HelpPagesController::PER_PAGE', 2)
      get '/api/omni/help/acme-help'
      expect(response.body).to include('Alpha', 'Beta', '?lang=en&amp;page=2')
      expect(response.body).not_to include('Gamma')
      get '/api/omni/help/acme-help', params: { page: 2 }
      expect(response.body).to include('Gamma', '?lang=en&amp;page=1')
      expect(response.body).not_to include('Alpha')
    end
  end

  describe 'what the AI may read' do
    def ai_answer(account, **params)
      secret = 'omni-spec-service-secret-0123456789abcdef'
      previous = ENV.fetch('OMNI_SERVICE_TOKEN_SECRET', nil)
      ENV['OMNI_SERVICE_TOKEN_SECRET'] = secret
      now = Time.now.to_i
      token = JWT.encode({ iss: 'omni-ai', aud: 'omni-core', account_id: account.id, iat: now, exp: now + 60 }, secret, 'HS256')
      get '/api/omni/internal/v1/help_articles', params: params, headers: { 'Authorization' => "Bearer #{token}" }
      response.parsed_body
    ensure
      ENV['OMNI_SERVICE_TOKEN_SECRET'] = previous
    end

    def ai_articles(account)
      ai_answer(account)['articles']
    end

    it 'hands them over in batches' do
      ids = Array.new(2) { |i| publish(title: "Part #{i}")['id'] }
      stub_const('Omni::Internal::V1::HelpArticlesController::MAX', 1)
      first = ai_answer(workspace)
      second = ai_answer(workspace, after_id: first['next'])
      expect((first['articles'] + second['articles']).map { |a| a['id'] }).to eq(ids)
      expect(second['next']).to be_nil
    end

    it 'gives each address with its domain' do
      open_center
      article = publish
      previous = ENV.fetch('FRONTEND_URL', nil)
      ENV['FRONTEND_URL'] = 'https://desk.example.test/'
      expect(ai_articles(workspace).sole['url']).to eq("https://desk.example.test/help/acme-help/a/#{article['id']}")
    ensure
      ENV['FRONTEND_URL'] = previous
    end

    it 'is only what a customer may read' do
      shown = publish(title: 'For customers')
      write(title: 'Team only', status: 'published')
      write(title: 'Draft', audience: 'public')

      expect(ai_articles(workspace).map { |a| a['id'] }).to eq([shown['id']])
      expect(ai_articles(other)).to eq([])
    end

    it 'is read again when an article leaves the customers' do
      article = publish
      expect do
        patch "/api/omni/v1/help-articles/#{article['id']}", params: { audience: 'internal' }, headers: supervisor, as: :json
      end.to have_enqueued_job(Omni::HelpAiSyncJob).with(workspace.id)
    end
  end
end
