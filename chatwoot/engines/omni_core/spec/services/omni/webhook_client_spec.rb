# frozen_string_literal: true

require_relative '../../public_api_helper'

# Real connections to a small https server of the test, on this machine.
RSpec.describe Omni::WebhookClient do
  def certificate_for(name, key)
    OpenSSL::X509::Certificate.new.tap do |cert|
      cert.version = 2
      cert.serial = 1
      cert.subject = cert.issuer = OpenSSL::X509::Name.parse("/CN=#{name}")
      cert.public_key = key.public_key
      cert.not_before = 1.hour.ago
      cert.not_after = 1.hour.from_now
      factory = OpenSSL::X509::ExtensionFactory.new(cert, cert)
      cert.add_extension(factory.create_extension('subjectAltName', "DNS:#{name}"))
      cert.add_extension(factory.create_extension('basicConstraints', 'CA:TRUE', true))
      cert.sign(key, OpenSSL::Digest.new('SHA256'))
    end
  end

  # Answers every connection with the block; => [port, trusted store, what was received]
  def https_server(name: 'hooks.example.com', &answer)
    key = OpenSSL::PKey::RSA.new(2048)
    cert = certificate_for(name, key)
    context = OpenSSL::SSL::SSLContext.new
    context.cert = cert
    context.key = key
    tcp = TCPServer.new('127.0.0.1', 0)
    received = Queue.new
    @thread = Thread.new do
      loop do
        socket = OpenSSL::SSL::SSLSocket.new(tcp.accept, context).tap(&:accept)
        head = +''
        head << socket.gets until head.end_with?("\r\n\r\n")
        received << [head, socket.read(head[/Content-Length: (\d+)/, 1].to_i)]
        answer.call(socket)
        socket.close
      rescue OpenSSL::SSL::SSLError, SystemCallError, IOError
        next
      end
    end
    @thread.report_on_exception = false
    [tcp.addr[1], OpenSSL::X509::Store.new.tap { |store| store.add_cert(cert) }, received]
  end

  after { @thread&.kill }

  # The test server is on this machine: only the address check is told otherwise.
  def reach(port)
    stub_const('Omni::WebhookClient::PORTS', [443, 8443, port])
    allow(SsrfFilter::DEFAULT_RESOLVER).to receive(:call).and_return([IPAddr.new('127.0.0.1')])
    allow(SafeMailServer).to receive(:public_address?).and_return(true)
  end

  def post(port, store)
    described_class.new(cert_store: store)
                   .post("https://hooks.example.com:#{port}/in?a=1", headers: { 'webhook-id' => 'x1' }, body: '{"é":1}')
  end

  def refusal
    yield
    nil
  rescue described_class::RefusedError => e
    e.code
  end

  it 'posts the body and gives back the number of the answer' do
    port, store, received = https_server { |socket| socket.write("HTTP/1.1 204 No Content\r\n\r\n") }
    reach(port)
    expect(post(port, store)).to eq(204)
    head, body = received.pop
    expect(head).to start_with("POST /in?a=1 HTTP/1.1\r\n").and include("Host: hooks.example.com:#{port}", 'webhook-id: x1')
    expect(body.force_encoding('UTF-8')).to eq('{"é":1}')
  end

  it 'does not follow a redirect into the network' do
    port, store, received = https_server { |s| s.write("HTTP/1.1 302 Found\r\nLocation: http://169.254.169.254/latest\r\n\r\n") }
    reach(port)
    expect(post(port, store)).to eq(302)
    expect(received.size).to eq(1)
  end

  it 'connects to the very address it checked, however the name answers next time' do
    port, store, received = https_server { |socket| socket.write("HTTP/1.1 200 OK\r\n\r\n") }
    stub_const('Omni::WebhookClient::PORTS', [port])
    answers = [[IPAddr.new('127.0.0.1')], [IPAddr.new('10.0.0.1')]]
    allow(SsrfFilter::DEFAULT_RESOLVER).to receive(:call) { answers.shift }
    allow(SafeMailServer).to receive(:public_address?) { |ip| ip.to_s == '127.0.0.1' }
    allow(Socket).to receive(:tcp).and_call_original
    expect(post(port, store)).to eq(200)
    expect(Socket).to have_received(:tcp).once.with('127.0.0.1', port, connect_timeout: described_class::CONNECT_TIMEOUT)
    expect(received.size).to eq(1)
    expect(refusal { post(port, store) }).to eq('address_not_public')
    expect(received.size).to eq(1)
  end

  it 'refuses every address that is not public, also hidden in another notation' do
    %w[127.0.0.1 10.1.2.3 172.16.0.1 192.168.1.1 169.254.169.254 100.64.0.1 0.0.0.0 ::1 fc00::1 fe80::1 ::ffff:127.0.0.1
       64:ff9b::7f00:1 2002:7f00:1::].each do |ip|
      allow(SsrfFilter::DEFAULT_RESOLVER).to receive(:call).and_return([IPAddr.new(ip)])
      expect(refusal { described_class.resolve!('https://hooks.example.com/') }).to eq('address_not_public'), ip
    end
  end

  # The list of the gem itself, with nothing of ours in front of it.
  it 'has a gem below it that knows these addresses' do
    %w[::ffff:127.0.0.1 64:ff9b::a9fe:a9fe 2002:7f00:1:: ::].each do |literal|
      addresses = SsrfFilter::DEFAULT_RESOLVER.call(literal)
      expect(addresses).to eq([IPAddr.new(literal)])
      expect(SafeMailServer.public_address?(addresses.first)).to be(false), literal
      expect { SsrfFilter.get("https://[#{literal}]/") }.to raise_error(SsrfFilter::PrivateIPAddress), literal
    end
  end

  it 'refuses an address written as a number, however it is written' do
    ['127.0.0.1', '93.184.216.34', '[::1]', '[::ffff:127.0.0.1]', '[64:ff9b::a9fe:a9fe]', '[2002:7f00:1::]', '[::]',
     '2130706433', '0177.0.0.1', '0x7f.1', '127.1'].each do |host|
      expect(refusal { described_class.resolve!("https://#{host}/") }).to eq('invalid_address'), host
    end
  end

  it 'refuses the product’s own address' do
    allow(ENV).to receive(:fetch).and_call_original
    allow(ENV).to receive(:fetch).with('FRONTEND_URL', '').and_return('https://support.example.com')
    allow(SsrfFilter::DEFAULT_RESOLVER).to receive(:call).and_return([IPAddr.new('93.184.216.34')])
    %w[https://SUPPORT.example.com/api https://support.example.com./api https://93.184.216.34/api].each do |url|
      expect(refusal { described_class.resolve!(url) }).to eq('invalid_address'), url
    end
    expect(refusal { described_class.resolve!('https://shop.example.com/in') }).to be_nil
  end

  it 'refuses a certificate of another name or an unknown authority' do
    port, store, = https_server(name: 'other.example.com') { |socket| socket.write("HTTP/1.1 200 OK\r\n\r\n") }
    reach(port)
    expect(refusal { post(port, store) }).to eq('tls_failed')
    expect(refusal { post(port, nil) }).to eq('tls_failed')
  end

  it 'gives up on a receiver that is slow, endless or talks nonsense' do
    stub_const('Omni::WebhookClient::DEADLINE', 0.5)
    { 'timeout' => ->(_) { sleep 2 }, 'bad_answer' => ->(socket) { 100.times { socket.write('x' * 10_000) } } }.each do |code, answer|
      port, store, = https_server(&answer)
      reach(port)
      started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      expect(refusal { post(port, store) }).to eq(code)
      expect(Process.clock_gettime(Process::CLOCK_MONOTONIC) - started).to be < 1.5
      @thread.kill
    end
  end

  it 'says when nobody answers' do
    port = TCPServer.open('127.0.0.1', 0) { |server| server.addr[1] }
    reach(port)
    expect(refusal { post(port, nil) }).to eq('unreachable')
  end
end
