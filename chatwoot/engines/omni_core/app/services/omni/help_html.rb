# frozen_string_literal: true

module Omni
  # The only way an article body gets in: a strict allow list, applied on the server.
  module HelpHtml
    IMAGE_PATH = '/api/omni/v1/help-images/'
    IMAGE_PURPOSE = :omni_help_image

    TAGS = %w[p br h2 h3 h4 ul ol li strong b em i u s blockquote pre code hr a img table thead tbody tr th td].freeze
    ATTRIBUTES = { 'a' => %w[href], 'img' => %w[src alt], 'th' => %w[colspan rowspan], 'td' => %w[colspan rowspan] }.freeze
    RENAMED = { 'h1' => 'h2', 'h5' => 'h4', 'h6' => 'h4', 'div' => 'p' }.freeze
    # Removed with everything inside; any other unknown element only loses its tag.
    DROPPED = %w[script style iframe frame frameset object embed applet noscript noembed noframes template svg math form
                 select textarea button input title head meta link base plaintext xmp].freeze
    LINK = %r{\A(?:https?://|mailto:|tel:|/help/)}i
    BLOCKS = %w[p h2 h3 h4 li tr blockquote pre br hr ul ol table].freeze

    class << self
      def clean(html, account_id)
        fragment = Nokogiri::HTML5.fragment(html.to_s)
        walk(fragment, account_id)
        fragment.to_html.strip
      end

      # What search and the AI read: the words, one block on a line.
      def text(html)
        fragment = Nokogiri::HTML5.fragment(html.to_s)
        fragment.css(BLOCKS.join(',')).each { |node| node.add_next_sibling("\n") }
        fragment.css('td,th').each { |node| node.add_next_sibling(' ') }
        fragment.text.gsub(/[ \t\u00a0]+/, ' ').gsub(/ ?\n[\n ]*/, "\n").strip
      end

      def image_url(blob)
        "#{IMAGE_PATH}#{verifier.generate([blob.metadata['omni_account_id'], blob.id], purpose: IMAGE_PURPOSE)}"
      end

      # [account_id, blob_id] of an address this server made, else nil.
      def image_ids(token)
        verifier.verified(token.to_s, purpose: IMAGE_PURPOSE)
      end

      private

      def verifier
        Rails.application.message_verifier(IMAGE_PURPOSE)
      end

      def walk(parent, account_id)
        parent.children.to_a.each do |node|
          next if node.text? && !node.cdata?
          next node.remove unless node.element? && node.namespace.nil? && !DROPPED.include?(node.name)

          walk(node, account_id)
          node.name = RENAMED.fetch(node.name, node.name)
          next node.replace(node.children) unless TAGS.include?(node.name)

          scrub(node, account_id)
        end
      end

      def scrub(node, account_id)
        allowed = ATTRIBUTES.fetch(node.name, [])
        node.attribute_nodes.each { |attr| attr.remove unless allowed.include?(attr.name) && attr.namespace.nil? }
        case node.name
        when 'a' then scrub_link(node)
        when 'img' then node.remove unless own_image?(node['src'], account_id)
        when 'td', 'th' then %w[colspan rowspan].each { |name| node.remove_attribute(name) unless node[name].to_s.match?(/\A\d{1,2}\z/) }
        end
      end

      def scrub_link(node)
        href = node['href'].to_s.strip
        return node.remove_attribute('href') unless href.match?(LINK)

        node['href'] = href
        node['rel'] = 'noopener noreferrer nofollow'
        node['target'] = '_blank'
      end

      def own_image?(src, account_id)
        src.to_s.start_with?(IMAGE_PATH) && image_ids(src.delete_prefix(IMAGE_PATH))&.first == account_id
      end
    end
  end
end
