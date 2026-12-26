# frozen_string_literal: true

module Omni
  # The company chooses its colour freely. These say which text can be read on it, and how dark it has to be to be
  # read as text itself. The same rules as widget/src/colour.ts, for the pages and mails that the server draws.
  module ReadableColour
    WHITE = '#FFFFFF'
    NAVY = '#131B45'
    BLACK = '#000000'
    READABLE = 4.5

    module_function

    # White or dark text on the colour. Black only where neither white nor navy can be read.
    def on(background)
      [WHITE, NAVY].find { |text| contrast(text, background) >= READABLE } || BLACK
    end

    # The same colour, darker only as far as needed to be read as text on a light page.
    def ink(hex, paper = WHITE)
      100.step(2, -2) do |percent|
        shade = percent == 100 ? hex : to_hex(channels(hex).map { |value| value * percent / 100.0 })
        return shade if contrast(shade, paper) >= READABLE
      end
      BLACK
    end

    def contrast(one, other)
      dark, light = [luminance(one), luminance(other)].sort
      (light + 0.05) / (dark + 0.05)
    end

    def luminance(hex)
      red, green, blue = channels(hex).map do |value|
        share = value / 255.0
        share <= 0.03928 ? share / 12.92 : ((share + 0.055) / 1.055)**2.4
      end
      (0.2126 * red) + (0.7152 * green) + (0.0722 * blue)
    end

    def channels(hex)
      hex.scan(/\h{2}/).map(&:hex)
    end

    def to_hex(values)
      "##{values.map { |value| value.round.to_s(16).rjust(2, '0') }.join.upcase}"
    end
  end
end
