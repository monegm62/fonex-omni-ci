# frozen_string_literal: true

require 'openssl'
require 'socket'

# A small mail server on 127.0.0.1 that keeps what it was given.
class OmniSmtpServer
  Mail = Struct.new(:from, :to, :data, :login, keyword_init: true) do
    def message = ::Mail.new(data)
  end

  attr_reader :port, :mails, :logins

  # refuse: :auth, :sender or :relay. tls: TLS from the first byte with a self-signed certificate. silent: never greets.
  # drip: a greeting that never ends. rude: hangs up instead of answering QUIT.
  def initialize(refuse: nil, tls: false, silent: false, drip: false, rude: false)
    @refuse = refuse
    @drip = drip
    @rude = rude
    @silent = silent
    @mails = []
    @logins = []
    @tcp = TCPServer.new('127.0.0.1', 0)
    @port = @tcp.addr[1]
    @server = tls ? OpenSSL::SSL::SSLServer.new(@tcp, tls_context) : @tcp
    @thread = Thread.new { serve }
  end

  def close
    @thread.kill
    @tcp.close
  end

  private

  def serve
    loop do
      socket = @server.accept
      talk(socket)
    rescue IOError, SystemCallError, OpenSSL::SSL::SSLError
      next
    ensure
      socket&.close
    end
  end

  def talk(socket)
    return sleep if @silent
    return loop { socket.write('2') && sleep(0.1) } if @drip

    mail = Mail.new(to: [])
    socket.write("220 test ESMTP\r\n")
    while (line = socket.gets)
      return if @rude && line.start_with?('QUIT')

      answer = answer_to(socket, mail, line.chomp)
      socket.write("#{answer}\r\n")
      break if answer.start_with?('221')
    end
  end

  def answer_to(socket, mail, line)
    case line
    when /\AEHLO/i then "250-test\r\n250 AUTH LOGIN PLAIN"
    when /\AAUTH LOGIN/i then login(socket, mail, line.split[2])
    when /\AMAIL FROM:<(.*?)>/i
      mail.from = Regexp.last_match(1)
      @refuse == :sender ? '553 sender not allowed' : '250 ok'
    when /\ARCPT TO:<(.*?)>/i
      mail.to << Regexp.last_match(1)
      @refuse == :relay ? '550 5.7.1 Relaying denied' : '250 ok'
    when /\ADATA/i then receive(socket, mail)
    when /\AQUIT/i then '221 bye'
    else '250 ok'
    end
  end

  def login(socket, mail, first)
    user = first ? first.unpack1('m') : ask(socket, 'VXNlcm5hbWU6')
    password = ask(socket, 'UGFzc3dvcmQ6')
    @logins << [user, password]
    mail.login = [user, password]
    @refuse == :auth ? '535 wrong user or password' : '235 ok'
  end

  def ask(socket, prompt)
    socket.write("334 #{prompt}\r\n")
    socket.gets.to_s.chomp.unpack1('m')
  end

  def receive(socket, mail)
    socket.write("354 go\r\n")
    lines = []
    while (line = socket.gets) && line != ".\r\n"
      lines << line.delete_prefix('.')
    end
    @mails << Mail.new(from: mail.from, to: mail.to.dup, data: lines.join, login: mail.login)
    mail.to.clear
    '250 queued'
  end

  def tls_context
    key = OpenSSL::PKey::RSA.new(2048)
    certificate = OpenSSL::X509::Certificate.new
    certificate.subject = certificate.issuer = OpenSSL::X509::Name.parse('/CN=127.0.0.1')
    certificate.public_key = key.public_key
    certificate.serial = 1
    certificate.not_before = Time.now - 60
    certificate.not_after = Time.now + 3600
    certificate.sign(key, OpenSSL::Digest.new('SHA256'))
    OpenSSL::SSL::SSLContext.new.tap do |context|
      context.cert = certificate
      context.key = key
    end
  end
end
