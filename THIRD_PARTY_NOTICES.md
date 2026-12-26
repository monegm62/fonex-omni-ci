# Third-Party Notices

Fonex Omni is built on the work of others. This file names all of it: the programs a server runs, the models, and every package
inside our images and web pages. The full licence texts are in the images: for Ruby gems in the folder of each gem, for Python
packages in their `*.dist-info` folders, for npm packages in `node_modules` (omni-flows, omni-voice) and, for what is packed into
the web app, in `/app/third-party-licences.txt`.

## Programs

| Program | Licence | How it is used |
|---|---|---|
| [Chatwoot](https://github.com/chatwoot/chatwoot) 4.20.3, community part | MIT (`chatwoot/LICENSE`); its `enterprise/` folder is not included | changed; the base of omni-core |
| [Keycloak](https://www.keycloak.org) | Apache-2.0 | its own image, unchanged, with our sign-in page. It contains OpenJDK (GPL-2.0 with the Classpath Exception) |
| [PostgreSQL](https://www.postgresql.org), [pgvector](https://github.com/pgvector/pgvector) | PostgreSQL Licence | their image, unchanged |
| [Redis](https://redis.io) 7.4 | RSALv2 or SSPLv1 (not open source) | its own image, unchanged, only inside the installation |
| [nginx](https://nginx.org) | BSD-2-Clause | its own image, unchanged |
| [Ruby](https://www.ruby-lang.org) | Ruby Licence or BSD-2-Clause | base of omni-core |
| [Python](https://www.python.org) | PSF-2.0 | base of omni-ai |
| [Node.js](https://nodejs.org) | MIT | base of omni-flows and omni-voice; builds the web pages |
| [Debian](https://www.debian.org), [Alpine Linux](https://alpinelinux.org) | many; each package has its own, in `/usr/share/doc` or the package list | base of the images; from Debian also libvips (LGPL-2.1-or-later) and the PostgreSQL client |

## Libraries under the LGPL

They are separate files that can be replaced, unchanged except where it is said. Their source code is at the address, in the
version that the lists below name.

| Library | Licence | Where |
|---|---|---|
| [Sidekiq](https://github.com/sidekiq/sidekiq) | LGPL-3.0 | omni-core |
| [psycopg](https://github.com/psycopg/psycopg) | LGPL-3.0-only | omni-ai |
| [FFmpeg](https://ffmpeg.org) 8, inside the package `av` ([its build](https://github.com/PyAV-Org/pyav-ffmpeg)) | LGPL-3.0-or-later | omni-ai with voice: reads customers' sound |
| GnuTLS, Nettle and Hogweed, GMP, libunistring, alsa-lib, inside the same package | LGPL (2.1 or 3, or later) | omni-ai with voice |

The same package also contains dav1d, libvpx, Opus, libwebp, VMAF (BSD), SVT-AV1 (BSD-3-Clause-Clear), oneVPL, libdrm and libxcb (MIT).
Its two video encoders under the GPL, x264 and x265, are **not** in our image: the build puts empty libraries of our own in their
place (`omni-ai/scripts/drop_gpl_encoders.sh`).

## Fonts

The web app and the sign-in page bring their own fonts, unchanged; nothing is fetched from another address.

| Font | Licence | Where |
|---|---|---|
| [Inter](https://github.com/rsms/inter), from `@fontsource-variable/inter` | OFL-1.1 | the web app (licence text: `/app/font-licences.txt`); the sign-in page (`dev/keycloak/themes/fonex-omni/login/resources/fonts`, with the licence text) |
| [IBM Plex Sans Arabic](https://github.com/IBM/plex), from `@fontsource/ibm-plex-sans-arabic` | OFL-1.1 | the same places |

# Models and speech components

## Midad (Egyptian Arabic Speech-to-Text)

- **Model**: [ehabnegm/Midad](https://huggingface.co/ehabnegm/Midad) (`midad.q4.onnx`, `tokenizer.model`)
- **Pinned revision**: `fcb8c7eaa4fdc14e6f2d92accd30ad9738e52c3f`
- **Author**: Ehab Negm (`ehabnegm`)
- **Licence**: Creative Commons Attribution 4.0 International ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/))
- **Changes made**: None; the ONNX weights and SentencePiece tokenizer are downloaded verbatim from the pinned revision and verified by SHA-256 before loading.

## Cohere Transcribe 2 Nano (Multilingual Speech-to-Text)

- **Model**: [CohereLabs/cohere-transcribe-2.0-nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano) (GGUF conversion: [handy-computer/cohere-transcribe-2.0-nano-gguf](https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf), `cohere-transcribe-2.0-nano-Q4_K_M.gguf`)
- **Pinned revision**: `e964315c3683c5c767418452ccce0819f455ac11`
- **Author**: Cohere Labs
- **Licence**: Apache License 2.0 ([Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0))
- **Changes made**: None; the quantized GGUF weights are downloaded verbatim from the pinned revision and verified by SHA-256 before loading.

## transcribe.cpp

- **Project**: [handy-computer/transcribe.cpp](https://github.com/handy-computer/transcribe.cpp) (`v0.6.0`, `transcribe-native-0.6.0-linux-x86_64-cpu-vulkan.tar.gz`)
- **Licence**: MIT License ([MIT](https://opensource.org/licenses/MIT))
- **Changes made**: None; the prebuilt native runtime is fetched at image build time and verified by SHA-256.

<!-- Below: written by scripts/third-party-notices.py -->

## Ruby gems (omni-core)

| Package | Version | Licence |
|---|---|---|
| [actioncable](https://rubyonrails.org) | 8.0.5.2 | MIT |
| [actionmailbox](https://rubyonrails.org) | 8.0.5.2 | MIT |
| [actionmailer](https://rubyonrails.org) | 8.0.5.2 | MIT |
| [actionpack](https://rubyonrails.org) | 8.0.5.2 | MIT |
| [actiontext](https://rubyonrails.org) | 8.0.5.2 | MIT |
| [actionview](https://rubyonrails.org) | 8.0.5.2 | MIT |
| [activejob](https://rubyonrails.org) | 8.0.5.2 | MIT |
| [activemodel](https://rubyonrails.org) | 8.0.5.2 | MIT |
| [activerecord](https://rubyonrails.org) | 8.0.5.2 | MIT |
| [activerecord-import](https://github.com/zdennis/activerecord-import) | 2.1.0 | MIT |
| [activestorage](https://rubyonrails.org) | 8.0.5.2 | MIT |
| [activesupport](https://rubyonrails.org) | 8.0.5.2 | MIT |
| [acts-as-taggable-on](https://github.com/mbleigh/acts-as-taggable-on) | 12.0.0 | MIT |
| [addressable](https://github.com/sporkmonger/addressable) | 2.10.0 | Apache-2.0 |
| [administrate](https://administrate-demo.herokuapp.com/) | 1.0.0 | MIT |
| [administrate-field-active_storage](https://github.com/Dreamersoul/administrate-field-active_storage) | 1.0.6 | MIT |
| [ai-agents](https://chatwoot.com/ai-agents) | 0.14.0 | see the package |
| [apnotic](http://github.com/ostinelli/apnotic) | 1.8.0 | MIT |
| [ast](https://whitequark.github.io/ast/) | 2.4.3 | MIT |
| [attr_extras](https://github.com/barsoom/attr_extras) | 7.1.0 | MIT |
| [audited](https://github.com/collectiveidea/audited) | 5.8.0 | MIT |
| [auth-sanitizer](https://github.com/ruby-oauth/auth-sanitizer) | 0.2.1 | MIT |
| [aws-actionmailbox-ses](https://github.com/aws/aws-actionmailbox-ses-ruby) | 0.1.0 | Apache-2.0 |
| [aws-eventstream](https://github.com/aws/aws-sdk-ruby) | 1.4.0 | Apache-2.0 |
| [aws-partitions](https://github.com/aws/aws-sdk-ruby) | 1.1198.0 | Apache-2.0 |
| [aws-sdk-cloudwatch](https://github.com/aws/aws-sdk-ruby) | 1.126.0 | Apache-2.0 |
| [aws-sdk-core](https://github.com/aws/aws-sdk-ruby) | 3.240.0 | Apache-2.0 |
| [aws-sdk-kms](https://github.com/aws/aws-sdk-ruby) | 1.118.0 | Apache-2.0 |
| [aws-sdk-s3](https://github.com/aws/aws-sdk-ruby) | 1.208.0 | Apache-2.0 |
| [aws-sdk-sesv2](https://github.com/aws/aws-sdk-ruby) | 1.92.0 | Apache-2.0 |
| [aws-sdk-sns](https://github.com/aws/aws-sdk-ruby) | 1.70.0 | Apache-2.0 |
| [aws-sigv4](https://github.com/aws/aws-sdk-ruby) | 1.12.1 | Apache-2.0 |
| [azure-blob](https://github.com/testdouble/azure-blob) | 0.8.0 | MIT |
| [barnes](https://github.com/heroku/barnes) | 0.0.9 | MIT |
| [base64](https://github.com/ruby/base64) | 0.3.0 | Ruby or BSD-2-Clause |
| [bcrypt](https://github.com/bcrypt-ruby/bcrypt-ruby) | 3.1.22 | MIT |
| [benchmark](https://github.com/ruby/benchmark) | 0.5.0 | Ruby or BSD-2-Clause |
| [bigdecimal](https://github.com/ruby/bigdecimal) | 4.1.2 | Ruby or BSD-2-Clause |
| [bootsnap](https://github.com/Shopify/bootsnap) | 1.16.0 | MIT |
| [browser](https://github.com/fnando/browser) | 5.3.1 | MIT |
| [builder](https://github.com/rails/builder) | 3.3.0 | MIT |
| [bundler](https://bundler.io) | 2.5.16 | MIT |
| [cgi](https://github.com/ruby/cgi) | 0.5.2 | Ruby or BSD-2-Clause |
| [cld3](https://github.com/akihikodaki/cld3-ruby) | 3.7.0 | Apache-2.0 |
| [commonmarker](https://github.com/gjtorikian/commonmarker) | 0.23.12 | MIT |
| [concurrent-ruby](http://www.concurrent-ruby.com) | 1.3.8 | MIT |
| [connection_pool](https://github.com/mperham/connection_pool) | 2.5.5 | MIT |
| [crass](https://github.com/rgrove/crass/) | 1.0.10 | MIT |
| [cronex](https://github.com/alpinweis/cronex) | 0.15.0 | Apache-2.0 |
| [csv](https://github.com/ruby/csv) | 3.3.0 | Ruby or BSD-2-Clause |
| [csv-safe](https://github.com/zvory/csv-safe) | 3.3.1 | MIT |
| [datadog](https://github.com/DataDog/dd-trace-rb) | 2.47.0 | BSD-3-Clause or Apache-2.0 |
| [datadog-ruby_core_source](https://github.com/DataDog/datadog-ruby_core_source) | 3.5.6 | MIT |
| [date](https://github.com/ruby/date) | 3.5.1 | Ruby or BSD-2-Clause |
| [declarative](https://github.com/apotonick/declarative) | 0.0.20 | MIT |
| [devise](https://github.com/heartcombo/devise) | 4.9.4 | MIT |
| [devise-secure_password](https://github.com/valimail/devise-secure_password) | 2.2.1 | MIT |
| [devise-two-factor](https://github.com/devise-two-factor/devise-two-factor) | 6.1.0 | MIT |
| [devise_token_auth](https://github.com/lynndylanhurley/devise_token_auth) | 1.2.5 | WTFPL |
| [digest-crc](https://github.com/postmodern/digest-crc#readme) | 0.6.5 | MIT |
| [domain_name](https://github.com/knu/ruby-domain_name) | 0.5.20190701 | BSD-2-Clause or BSD-3-Clause or MPL-2.0 |
| [dotenv](https://github.com/bkeepers/dotenv) | 3.1.2 | MIT |
| [dotenv-rails](https://github.com/bkeepers/dotenv) | 3.1.2 | MIT |
| [down](https://github.com/janko/down) | 5.4.0 | MIT |
| [drb](https://github.com/ruby/drb) | 2.2.3 | Ruby or BSD-2-Clause |
| [dry-cli](https://dry-rb.org/gems/dry-cli) | 1.1.0 | MIT |
| [ecma-re-validator](https://github.com/gjtorikian/ecma-re-validator) | 0.4.0 | MIT |
| [elastic-apm](https://github.com/elastic/apm-agent-ruby) | 4.6.2 | Apache-2.0 |
| [email-provider-info](https://github.com/fnando/email-provider-info) | 0.0.1 | MIT |
| [email_reply_trimmer](https://github.com/discourse/email_reply_trimmer) | 0.1.13 | MIT |
| [erb](https://github.com/ruby/erb) | 6.0.6 | Ruby or BSD-2-Clause |
| [erubi](https://github.com/jeremyevans/erubi) | 1.13.1 | MIT |
| [et-orbi](https://github.com/floraison/et-orbi) | 1.2.11 | MIT |
| [event_stream_parser](https://github.com/Shopify/event_stream_parser) | 1.0.0 | MIT |
| [execjs](https://github.com/rails/execjs) | 2.8.1 | MIT |
| [facebook-messenger](https://github.com/hyperoslo/facebook-messenger) | 2.0.1 | MIT |
| [faker](https://github.com/faker-ruby/faker) | 3.2.0 | MIT |
| [faraday](https://lostisland.github.io/faraday) | 2.14.4 | MIT |
| [faraday-mashify](https://github.com/sue445/faraday-mashify) | 1.0.0 | MIT |
| [faraday-multipart](https://github.com/lostisland/faraday-multipart) | 1.2.0 | MIT |
| [faraday-net_http](https://github.com/lostisland/faraday-net_http) | 3.4.4 | MIT |
| [faraday-retry](https://github.com/lostisland/faraday-retry) | 2.4.0 | MIT |
| [faraday_middleware-aws-sigv4](https://github.com/winebarrel/faraday_middleware-aws-sigv4) | 1.0.1 | MIT |
| [fcm](https://github.com/decision-labs/fcm) | 1.0.8 | MIT |
| [ffi](https://github.com/ffi/ffi/wiki) | 1.17.2 | BSD-3-Clause |
| [ffi-compiler](http://wiki.github.com/ffi/ffi) | 1.0.1 | Apache 2.0 |
| [firecrawl-sdk](https://github.com/mendableai/firecrawl) | 1.4.1 | MIT |
| [flag_shih_tzu](https://github.com/pboling/flag_shih_tzu) | 0.3.23 | MIT |
| [foreman](http://github.com/ddollar/foreman) | 0.87.2 | MIT |
| [fugit](https://github.com/floraison/fugit) | 1.11.1 | MIT |
| [gapic-common](https://github.com/googleapis/gapic-generator-ruby) | 0.20.0 | Apache-2.0 |
| [gemoji](https://github.com/github/gemoji) | 4.1.0 | MIT |
| [geocoder](http://www.rubygeocoder.com) | 1.8.1 | MIT |
| [gli](http://davetron5000.github.io/gli) | 2.22.2 | Apache-2.0 |
| [globalid](http://www.rubyonrails.org) | 1.2.1 | MIT |
| [gmail_xoauth](https://github.com/nfo/gmail_xoauth) | 0.4.3 | see the package |
| [google-apis-core](https://github.com/google/google-api-ruby-client) | 0.15.1 | Apache-2.0 |
| [google-apis-iamcredentials_v1](https://github.com/google/google-api-ruby-client) | 0.22.0 | Apache-2.0 |
| [google-apis-storage_v1](https://github.com/google/google-api-ruby-client) | 0.47.0 | Apache-2.0 |
| [google-cloud-core](https://github.com/googleapis/google-cloud-ruby/tree/master/google-cloud-core) | 1.7.1 | Apache-2.0 |
| [google-cloud-dialogflow-v2](https://github.com/googleapis/google-cloud-ruby) | 0.31.0 | Apache-2.0 |
| [google-cloud-env](https://github.com/googleapis/ruby-cloud-env) | 2.2.1 | Apache-2.0 |
| [google-cloud-errors](https://github.com/googleapis/google-cloud-ruby/tree/master/google-cloud-errors) | 1.3.1 | Apache-2.0 |
| [google-cloud-location](https://github.com/googleapis/google-cloud-ruby) | 0.6.0 | Apache-2.0 |
| [google-cloud-storage](https://github.com/googleapis/google-cloud-ruby/tree/master/google-cloud-storage) | 1.52.0 | Apache-2.0 |
| [google-cloud-translate-v3](https://github.com/googleapis/google-cloud-ruby) | 0.10.0 | Apache-2.0 |
| [google-protobuf](https://developers.google.com/protocol-buffers) | 3.25.7 | BSD-3-Clause |
| [googleapis-common-protos](https://github.com/googleapis/common-protos-ruby) | 1.6.0 | Apache-2.0 |
| [googleapis-common-protos-types](https://github.com/googleapis/common-protos-ruby) | 1.20.0 | Apache-2.0 |
| [googleauth](https://github.com/googleapis/google-auth-library-ruby) | 1.11.2 | Apache-2.0 |
| [groupdate](https://github.com/ankane/groupdate) | 6.8.0 | MIT |
| [grpc](https://github.com/google/grpc/tree/master/src/ruby) | 1.86.0 | Apache-2.0 |
| gserver | 0.0.1 | Ruby |
| [haikunator](https://github.com/usmanbashir/haikunator) | 1.1.1 | MIT |
| [hairtrigger](http://github.com/jenseng/hair_trigger) | 1.3.1 | MIT |
| [hana](http://github.com/tenderlove/hana) | 1.3.7 | MIT |
| [hash_diff](https://github.com/CodingZeal/hash_diff) | 1.1.1 | MIT |
| [hashie](https://github.com/hashie/hashie) | 5.1.0 | MIT |
| [html2text](https://github.com/soundasleep/html2text_ruby) | 0.4.0 | MIT |
| [http](https://github.com/httprb/http) | 5.1.1 | MIT |
| [http-2](https://github.com/igrigorik/http-2) | 1.2.3 | MIT |
| [http-accept](https://github.com/ioquatix/http-accept) | 1.7.0 | see the package |
| [http-cookie](https://github.com/sparklemotion/http-cookie) | 1.0.5 | MIT |
| [http-form_data](https://github.com/httprb/form_data.rb) | 2.3.0 | MIT |
| [httparty](https://github.com/jnunemaker/httparty) | 0.24.0 | MIT |
| [httpclient](https://github.com/nahi/httpclient) | 2.8.3 | ruby |
| [i18n](https://github.com/ruby-i18n/i18n) | 1.15.2 | MIT |
| [image_processing](https://github.com/janko/image_processing) | 1.12.2 | MIT |
| [io-console](https://github.com/ruby/io-console) | 0.8.2 | Ruby or BSD-2-Clause |
| [irb](https://github.com/ruby/irb) | 1.18.0 | Ruby or BSD-2-Clause |
| [iso-639](http://github.com/xwmx/iso-639) | 0.3.8 | MIT |
| [jbuilder](https://github.com/rails/jbuilder) | 2.15.1 | MIT |
| [jmespath](http://github.com/trevorrowe/jmespath.rb) | 1.6.2 | Apache-2.0 |
| [json](https://github.com/ruby/json) | 2.21.2 | Ruby |
| [json_refs](https://github.com/tzmfreedom/json_refs) | 0.1.8 | MIT |
| [json_schemer](https://github.com/davishmcclurg/json_schemer) | 0.2.24 | MIT |
| [judoscale-rails](https://judoscale.com) | 1.8.2 | MIT |
| [judoscale-ruby](https://judoscale.com) | 1.8.2 | MIT |
| [judoscale-sidekiq](https://judoscale.com) | 1.8.2 | MIT |
| [jwt](https://github.com/jwt/ruby-jwt) | 2.10.4 | MIT |
| [kaminari](https://github.com/kaminari/kaminari) | 1.2.2 | MIT |
| [kaminari-actionview](https://github.com/kaminari/kaminari) | 1.2.2 | MIT |
| [kaminari-activerecord](https://github.com/kaminari/kaminari) | 1.2.2 | MIT |
| [kaminari-core](https://github.com/kaminari/kaminari) | 1.2.2 | MIT |
| [koala](http://github.com/arsduo/koala) | 3.4.0 | MIT |
| [libdatadog](https://docs.datadoghq.com/tracing/) | 46.1.0.1.1 | Apache-2.0 |
| [libddwaf](https://github.com/DataDog/libddwaf-rb) | 1.30.0.1.0 | BSD-3-Clause |
| [line-bot-api](https://github.com/line/line-bot-sdk-ruby) | 1.28.0 | Apache-2.0 |
| [liquid](http://www.liquidmarkup.org) | 5.4.0 | MIT |
| [llhttp-ffi](https://github.com/metabahn/llhttp/) | 0.4.0 | MPL-2.0 |
| [logger](https://github.com/ruby/logger) | 1.7.0 | Ruby or BSD-2-Clause |
| [lograge](https://github.com/roidrage/lograge) | 0.14.0 | MIT |
| [loofah](https://github.com/flavorjones/loofah) | 2.25.3 | MIT |
| [mail](https://github.com/mikel/mail) | 2.9.1 | MIT |
| [marcel](https://github.com/rails/marcel) | 1.2.1 | MIT or Apache-2.0 |
| [maxminddb](https://github.com/yhirose/maxminddb) | 0.1.22 | MIT |
| [mime-types](https://github.com/mime-types/ruby-mime-types/) | 3.4.1 | MIT |
| [mime-types-data](https://github.com/mime-types/mime-types-data/) | 3.2023.0218.1 | MIT |
| [mini_magick](https://github.com/minimagick/minimagick) | 4.12.0 | MIT |
| [mini_mime](https://github.com/discourse/mini_mime) | 1.1.5 | MIT |
| [minitest](https://minite.st/) | 5.27.0 | MIT |
| [msgpack](https://msgpack.org/) | 1.8.7 | Apache-2.0 |
| [multi_json](https://github.com/intridea/multi_json) | 1.15.0 | MIT |
| [multi_xml](https://github.com/sferik/multi_xml) | 0.9.1 | MIT |
| [multipart-post](https://github.com/socketry/multipart-post) | 2.4.1 | MIT |
| [mutex_m](https://github.com/ruby/mutex_m) | 0.3.0 | Ruby or BSD-2-Clause |
| [neighbor](https://github.com/ankane/neighbor) | 0.2.3 | MIT |
| [net-http](https://github.com/ruby/net-http) | 0.9.1 | Ruby or BSD-2-Clause |
| [net-http2](http://github.com/ostinelli/net-http2) | 0.19.0 | MIT |
| [net-imap](https://github.com/ruby/net-imap) | 0.6.4.1 | Ruby or BSD-2-Clause |
| [net-pop](https://github.com/ruby/net-pop) | 0.1.2 | Ruby or BSD-2-Clause |
| [net-protocol](https://github.com/ruby/net-protocol) | 0.2.2 | Ruby or BSD-2-Clause |
| [net-smtp](https://github.com/ruby/net-smtp) | 0.3.4 | Ruby or BSD-2-Clause |
| [netrc](https://github.com/geemus/netrc) | 0.11.0 | MIT |
| [newrelic-sidekiq-metrics](https://github.com/RenoFi/newrelic-sidekiq-metrics) | 1.6.2 | MIT |
| [newrelic_rpm](https://github.com/newrelic/newrelic-ruby-agent) | 10.9.1 | Apache-2.0 |
| [nio4r](https://github.com/socketry/nio4r) | 2.7.5 | MIT or BSD-2-Clause |
| [nokogiri](https://nokogiri.org) | 1.19.5 | MIT |
| [oauth](https://github.com/ruby-oauth/oauth) | 1.1.6 | MIT |
| [oauth-tty](https://github.com/ruby-oauth/oauth-tty) | 1.0.8 | MIT |
| [oauth2](https://github.com/ruby-oauth/oauth2) | 2.0.22 | MIT |
| [oj](http://www.ohler.com/oj) | 3.17.8 | MIT |
| [omniauth](https://github.com/omniauth/omniauth) | 2.4.3 | MIT |
| [omniauth-google-oauth2](https://github.com/zquestz/omniauth-google-oauth2) | 1.1.3 | MIT |
| [omniauth-oauth2](https://github.com/omniauth/omniauth-oauth2) | 1.8.0 | MIT |
| [omniauth-rails_csrf_protection](https://github.com/cookpad/omniauth-rails_csrf_protection) | 1.0.2 | MIT |
| [omniauth-saml](https://github.com/omniauth/omniauth-saml) | 2.2.4 | MIT |
| [opensearch-ruby](https://github.com/opensearch-project/opensearch-ruby) | 3.4.0 | Apache-2.0 |
| [openssl](https://github.com/ruby/openssl) | 3.2.0 | Ruby |
| [opentelemetry-api](https://github.com/open-telemetry/opentelemetry-ruby) | 1.7.0 | Apache-2.0 |
| [opentelemetry-common](https://github.com/open-telemetry/opentelemetry-ruby) | 0.23.0 | Apache-2.0 |
| [opentelemetry-exporter-otlp](https://github.com/open-telemetry/opentelemetry-ruby) | 0.31.1 | Apache-2.0 |
| [opentelemetry-registry](https://github.com/open-telemetry/opentelemetry-ruby) | 0.4.0 | Apache-2.0 |
| [opentelemetry-sdk](https://github.com/open-telemetry/opentelemetry-ruby) | 1.10.0 | Apache-2.0 |
| [opentelemetry-semantic_conventions](https://github.com/open-telemetry/opentelemetry-ruby) | 1.36.0 | Apache-2.0 |
| [orm_adapter](http://github.com/ianwhite/orm_adapter) | 0.5.0 | MIT |
| [os](http://github.com/rdp/os) | 1.1.4 | MIT |
| [ostruct](https://github.com/ruby/ostruct) | 0.6.3 | Ruby or BSD-2-Clause |
| [parser](https://github.com/whitequark/parser) | 3.3.8.0 | MIT |
| [pg](https://github.com/ged/ruby-pg) | 1.5.3 | BSD-2-Clause |
| [pg_search](https://github.com/Casecommons/pg_search) | 2.3.6 | MIT |
| [pgvector](https://github.com/pgvector/pgvector-ruby) | 0.1.1 | MIT |
| [pp](https://github.com/ruby/pp) | 0.6.4 | Ruby or BSD-2-Clause |
| [prettyprint](https://github.com/ruby/prettyprint) | 0.2.0 | Ruby or BSD-2-Clause |
| [prism](https://github.com/ruby/prism) | 1.9.0 | MIT |
| [procore-sift](https://github.com/procore/sift) | 1.0.0 | MIT |
| [public_suffix](https://simonecarletti.com/code/publicsuffix-ruby) | 7.0.5 | MIT |
| [puma](https://puma.io) | 7.2.5 | BSD-3-Clause |
| [pundit](https://github.com/varvet/pundit) | 2.3.0 | MIT |
| [raabro](https://github.com/floraison/raabro) | 1.4.0 | MIT |
| [racc](https://github.com/ruby/racc) | 1.8.1 | Ruby or BSD-2-Clause |
| [rack](https://github.com/rack/rack) | 3.2.9 | MIT |
| [rack-attack](https://github.com/rack/rack-attack) | 6.7.0 | MIT |
| [rack-cors](https://github.com/cyu/rack-cors) | 2.0.0 | MIT |
| [rack-protection](https://sinatrarb.com/protection/) | 4.2.2 | MIT |
| [rack-proxy](https://github.com/ncr/rack-proxy) | 1.0.3 | MIT |
| [rack-session](https://github.com/rack/rack-session) | 2.1.2 | MIT |
| [rack-test](https://github.com/rack/rack-test) | 2.1.0 | MIT |
| [rack-timeout](https://github.com/zombocom/rack-timeout) | 0.6.3 | MIT |
| [rackup](https://github.com/rack/rackup) | 2.2.1 | MIT |
| [rails](https://rubyonrails.org) | 8.0.5.2 | MIT |
| [rails-dom-testing](https://github.com/rails/rails-dom-testing) | 2.3.0 | MIT |
| [rails-html-sanitizer](https://github.com/rails/rails-html-sanitizer) | 1.7.2 | MIT |
| [rails-i18n](https://github.com/svenfuchs/rails-i18n) | 8.0.2 | MIT |
| [railties](https://rubyonrails.org) | 8.0.5.2 | MIT |
| [rake](https://github.com/ruby/rake) | 13.2.1 | MIT |
| [rbs](https://github.com/ruby/rbs) | 4.0.3 | BSD-2-Clause or Ruby |
| [rdoc](https://ruby.github.io/rdoc) | 8.0.0 | Ruby or GPL-2.0-only |
| [redis](https://github.com/redis/redis-rb) | 5.0.6 | MIT |
| [redis-client](https://github.com/redis-rb/redis-client) | 0.26.4 | MIT |
| [redis-namespace](https://github.com/resque/redis-namespace) | 1.10.0 | MIT |
| [regexp_parser](https://github.com/ammar/regexp_parser) | 2.10.0 | MIT |
| [reline](https://github.com/ruby/reline) | 0.6.3 | Ruby |
| [representable](https://github.com/trailblazer/representable/) | 3.2.0 | MIT |
| [request_store](https://github.com/steveklabnik/request_store) | 1.5.1 | MIT |
| [responders](https://github.com/heartcombo/responders) | 3.1.1 | MIT |
| [rest-client](https://github.com/rest-client/rest-client) | 2.1.0 | MIT |
| [retriable](http://github.com/kamui/retriable) | 3.1.2 | MIT |
| [reverse_markdown](http://github.com/xijo/reverse_markdown) | 2.1.1 | WTFPL |
| [rexml](https://github.com/ruby/rexml) | 3.4.4 | BSD-2-Clause |
| [rotp](https://github.com/mdp/rotp) | 6.3.0 | MIT |
| [ruby-openai](https://github.com/alexrudall/ruby-openai) | 7.3.1 | MIT |
| [ruby-saml](https://github.com/saml-toolkits/ruby-saml) | 1.18.1 | MIT |
| [ruby-vips](http://github.com/libvips/ruby-vips) | 2.3.0 | MIT |
| [ruby2_keywords](https://github.com/ruby/ruby2_keywords) | 0.0.5 | Ruby or BSD-2-Clause |
| [ruby2ruby](https://github.com/seattlerb/ruby2ruby) | 2.5.0 | MIT |
| [ruby_llm](https://rubyllm.com) | 2.1.1 | MIT |
| [ruby_parser](https://github.com/seattlerb/ruby_parser) | 3.22.0 | MIT |
| [schematist](https://github.com/crmne/schematist#readme) | 1.1.0 | MIT |
| [scout_apm](https://github.com/scoutapp/scout_apm_ruby) | 5.8.0 | MIT |
| [searchkick](https://github.com/ankane/searchkick) | 5.5.2 | MIT |
| [securerandom](https://github.com/ruby/securerandom) | 0.4.1 | Ruby or BSD-2-Clause |
| [sentry-rails](https://github.com/getsentry/sentry-ruby/tree/5.19.0/sentry-rails) | 5.19.0 | MIT |
| [sentry-ruby](https://github.com/getsentry/sentry-ruby/tree/5.19.0/sentry-ruby) | 5.19.0 | MIT |
| [sentry-sidekiq](https://github.com/getsentry/sentry-ruby/tree/5.19.0/sentry-sidekiq) | 5.19.0 | MIT |
| [sexp_processor](https://github.com/seattlerb/sexp_processor) | 4.17.0 | MIT |
| [shopify_api](https://shopify.dev/docs/apps) | 14.8.0 | MIT |
| [sidekiq](https://sidekiq.org) | 7.3.10 | LGPL-3.0 |
| [sidekiq-cron](https://github.com/sidekiq-cron/sidekiq-cron) | 2.4.0 | MIT |
| [sidekiq_alive](https://github.com/arturictus/sidekiq_alive) | 2.5.0 | MIT |
| [signet](https://github.com/googleapis/signet) | 0.17.0 | Apache-2.0 |
| [slack-ruby-client](http://github.com/slack-ruby/slack-ruby-client) | 2.7.0 | MIT |
| [snaky_hash](https://github.com/ruby-oauth/snaky_hash) | 2.0.5 | MIT |
| [sorbet-runtime](https://sorbet.org) | 0.5.11934 | Apache-2.0 |
| [speedshop-cloudwatch](https://github.com/nateberkopec/speedshop-cloudwatch) | 0.2.1 | MIT |
| [sprockets](https://github.com/rails/sprockets) | 4.2.1 | MIT |
| [sprockets-rails](https://github.com/rails/sprockets-rails) | 3.5.2 | MIT |
| [ssrf_filter](https://github.com/arkadiyt/ssrf_filter) | 1.5.0 | MIT |
| [statsd-ruby](https://github.com/reinh/statsd) | 1.5.0 | MIT |
| [stripe](https://stripe.com/docs/api?lang=ruby) | 18.0.1 | MIT |
| [telephone_number](https://github.com/mobi/telephone_number) | 1.4.20 | MIT |
| [thor](http://whatisthor.com/) | 1.4.0 | MIT |
| [timeout](https://github.com/ruby/timeout) | 0.6.1 | Ruby or BSD-2-Clause |
| [trailblazer-option](https://trailblazer.to/) | 0.1.2 | MIT |
| [tsort](https://github.com/ruby/tsort) | 0.2.0 | Ruby or BSD-2-Clause |
| [twilio-ruby](https://github.com/twilio/twilio-ruby) | 7.6.0 | MIT |
| [twitty](https://www.chatwoot.com) | 0.1.5 | MIT |
| [tzinfo](https://tzinfo.github.io) | 2.0.6 | MIT |
| [tzinfo-data](https://tzinfo.github.io) | 1.2026.4 | MIT |
| [uber](https://github.com/apotonick/uber) | 0.1.0 | MIT |
| [uglifier](http://github.com/lautis/uglifier) | 4.2.0 | MIT |
| [unf](https://github.com/knu/ruby-unf) | 0.1.4 | 2-clause BSDL |
| [unf_ext](https://github.com/knu/ruby-unf_ext) | 0.0.8.2 | MIT |
| [unicode](http://www.yoshidam.net/Ruby.html#unicode) | 0.4.4.5 | Ruby |
| [uri](https://github.com/ruby/uri) | 1.1.1 | Ruby or BSD-2-Clause |
| [uri_template](http://github.com/hannesg/uri_template) | 0.7.0 | MIT |
| [useragent](https://github.com/gshutler/useragent) | 0.16.11 | MIT |
| [valid_email2](https://github.com/micke/valid_email2) | 5.2.6 | MIT |
| [version_gem](https://github.com/ruby-oauth/version_gem) | 1.1.11 | MIT |
| [vite_rails](https://github.com/ElMassimo/vite_ruby) | 3.10.0 | MIT |
| [vite_ruby](https://github.com/ElMassimo/vite_ruby) | 3.10.6 | MIT |
| [warden](https://github.com/hassox/warden) | 1.2.9 | MIT |
| [web-push](https://github.com/pushpad/web-push) | 3.0.1 | MIT |
| [websocket-driver](https://github.com/faye/websocket-driver-ruby) | 0.9.2 | Apache-2.0 |
| [websocket-extensions](https://github.com/faye/websocket-extensions-ruby) | 0.3.0 | Apache-2.0 |
| [wisper](https://github.com/krisleech/wisper) | 2.0.0 | MIT |
| [working_hours](https://github.com/intrepidd/working_hours) | 1.4.1 | MIT |
| [zeitwerk](https://github.com/fxn/zeitwerk) | 2.8.3 | MIT |

## Python packages (omni-ai)

| Package | Version | Licence |
|---|---|---|
| [alembic](https://pypi.org/project/alembic/) | 1.20.1 | MIT |
| [amqp](http://github.com/celery/py-amqp) | 5.4.2 | BSD License |
| [annotated-doc](https://pypi.org/project/annotated-doc/) | 0.0.7 | MIT |
| [annotated-types](https://pypi.org/project/annotated-types/) | 0.8.0 | MIT |
| [anyio](https://pypi.org/project/anyio/) | 4.16.0 | MIT |
| [attrs](https://pypi.org/project/attrs/) | 26.1.0 | MIT |
| [av](https://pypi.org/project/av/) | 18.1.1 | BSD-3-Clause |
| [billiard](https://github.com/celery/billiard) | 4.3.2 | BSD License |
| [celery](https://docs.celeryq.dev/) | 5.7.0 | BSD-3-Clause |
| [certifi](https://github.com/certifi/python-certifi) | 2026.11.20 | Mozilla Public License 2.0 (MPL 2.0) |
| [cffi](https://pypi.org/project/cffi/) | 2.1.1 | MIT-0 |
| [click](https://pypi.org/project/click/) | 8.5.1 | BSD-3-Clause |
| [click-didyoumean](https://github.com/click-contrib/click-didyoumean) | 0.3.1 | MIT License |
| [click-plugins](https://github.com/click-contrib/click-plugins) | 1.1.1.2 | BSD License |
| [click-repl](https://github.com/click-contrib/click-repl) | 0.4.1 | MIT |
| [cryptography](https://pypi.org/project/cryptography/) | 51.0.1 | Apache-2.0 OR BSD-3-Clause |
| [ctranslate2](https://opennmt.net) | 4.9.5 | MIT |
| [et-xmlfile](https://foss.heptapod.net/openpyxl/et_xmlfile) | 2.0.0 | MIT License |
| [fastapi](https://pypi.org/project/fastapi/) | 0.168.5 | MIT |
| [faster-whisper](https://github.com/SYSTRAN/faster-whisper) | 1.2.1 | MIT License |
| [filelock](https://pypi.org/project/filelock/) | 4.7.0 | MIT |
| [flatbuffers](https://google.github.io/flatbuffers/) | 26.12.11 | Apache 2.0 |
| [fsspec](https://pypi.org/project/fsspec/) | 2026.9.0 | BSD-3-Clause |
| [h11](https://github.com/python-hyper/h11) | 0.16.0 | MIT License |
| [hf-xet](https://pypi.org/project/hf-xet/) | 1.8.2 | Apache-2.0 |
| [httpcore](https://pypi.org/project/httpcore/) | 1.0.9 | BSD-3-Clause |
| [httpcore2](https://pypi.org/project/httpcore2/) | 2.18.2 | BSD-3-Clause |
| [httptools](https://pypi.org/project/httptools/) | 0.9.0 | MIT |
| [httpx](https://pypi.org/project/httpx/) | 0.29.0 | BSD-3-Clause |
| [httpx2](https://pypi.org/project/httpx2/) | 2.18.2 | BSD-3-Clause |
| [huggingface-hub](https://github.com/huggingface/huggingface_hub) | 2.8.0 | Apache Software License |
| [idna](https://pypi.org/project/idna/) | 3.22 | BSD-3-Clause |
| [jsonschema](https://pypi.org/project/jsonschema/) | 4.26.0 | MIT |
| [jsonschema-specifications](https://pypi.org/project/jsonschema-specifications/) | 2025.9.1 | MIT |
| [kombu](https://kombu.readthedocs.io) | 5.7.0 | BSD-3-Clause |
| [lxml](https://lxml.de/) | 6.2.1 | BSD-3-Clause |
| [mako](https://pypi.org/project/mako/) | 1.4.3 | MIT |
| [markupsafe](https://pypi.org/project/markupsafe/) | 3.0.4 | BSD-3-Clause |
| [mcp](https://pypi.org/project/mcp/) | 2.3.0 | MIT License |
| [mcp-types](https://pypi.org/project/mcp-types/) | 2.3.0 | MIT License |
| [numpy](https://pypi.org/project/numpy/) | 2.5.5 | BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0 |
| [onnxruntime](https://onnxruntime.ai) | 1.32.0 | MIT License |
| [openpyxl](https://openpyxl.readthedocs.io) | 3.1.5 | MIT License |
| [opentelemetry-api](https://pypi.org/project/opentelemetry-api/) | 1.46.2 | Apache-2.0 |
| [packaging](https://pypi.org/project/packaging/) | 26.3 | Apache-2.0 OR BSD-2-Clause |
| [pgvector](https://pypi.org/project/pgvector/) | 0.5.1 | MIT |
| [prompt-toolkit](https://pypi.org/project/prompt-toolkit/) | 3.0.53 | BSD License |
| [protobuf](https://developers.google.com/protocol-buffers/) | 7.37.1 | BSD-3-Clause |
| [psycopg](https://pypi.org/project/psycopg/) | 3.3.11 | LGPL-3.0-only |
| [psycopg-binary](https://pypi.org/project/psycopg-binary/) | 3.3.11 | LGPL-3.0-only |
| [pycparser](https://pypi.org/project/pycparser/) | 3.12 | BSD-3-Clause |
| [pydantic](https://pypi.org/project/pydantic/) | 2.14.4 | MIT |
| [pydantic-core](https://github.com/pydantic/pydantic) | 2.50.5 | MIT |
| [pydantic-settings](https://pypi.org/project/pydantic-settings/) | 2.16.4 | MIT |
| [pyjwt](https://pypi.org/project/pyjwt/) | 2.15.1 | MIT |
| [pypdf](https://pypi.org/project/pypdf/) | 7.4.2 | BSD-3-Clause |
| [python-dateutil](https://github.com/dateutil/dateutil) | 2.9.0.post0 | BSD License, Apache Software License |
| [python-docx](https://pypi.org/project/python-docx/) | 1.2.0 | MIT License |
| [python-dotenv](https://pypi.org/project/python-dotenv/) | 1.2.4 | BSD-3-Clause |
| [python-multipart](https://pypi.org/project/python-multipart/) | 0.0.37 | Apache-2.0 |
| [pyyaml](https://pyyaml.org/) | 6.0.5 | MIT License |
| [redis](https://pypi.org/project/redis/) | 8.2.1 | MIT |
| [referencing](https://pypi.org/project/referencing/) | 0.37.0 | MIT |
| [rpds-py](https://pypi.org/project/rpds-py/) | 2026.12.2 | MIT |
| [sentencepiece](https://pypi.org/project/sentencepiece/) | 0.2.3 | Apache-2.0 |
| [six](https://github.com/benjaminp/six) | 1.17.0 | MIT License |
| [sqlalchemy](https://pypi.org/project/sqlalchemy/) | 2.1.10 | MIT |
| [sse-starlette](https://pypi.org/project/sse-starlette/) | 4.0.2 | BSD-3-Clause |
| [starlette](https://pypi.org/project/starlette/) | 1.11.2 | BSD-3-Clause |
| [tokenizers](https://pypi.org/project/tokenizers/) | 0.23.3 | Apache Software License |
| [tqdm](https://pypi.org/project/tqdm/) | 4.70.2 | MPL-2.0 AND MIT |
| [truststore](https://pypi.org/project/truststore/) | 0.10.5 | MIT |
| [typing-extensions](https://pypi.org/project/typing-extensions/) | 4.16.0 | PSF-2.0 |
| [typing-inspection](https://pypi.org/project/typing-inspection/) | 0.4.5 | MIT |
| [tzlocal](https://pypi.org/project/tzlocal/) | 5.4.5 | MIT |
| [uvicorn](https://pypi.org/project/uvicorn/) | 0.58.0 | BSD-3-Clause |
| [uvloop](https://pypi.org/project/uvloop/) | 0.24.0 | Apache Software License, MIT License |
| [vine](https://github.com/celery/vine) | 5.1.0 | BSD License |
| [watchfiles](https://github.com/samuelcolvin/watchfiles) | 1.3.0 | MIT License |
| [wcwidth](https://pypi.org/project/wcwidth/) | 0.9.6 | MIT License |
| [websockets](https://pypi.org/project/websockets/) | 17.4 | BSD-3-Clause |
| [xlrd](http://www.python-excel.org/) | 2.0.2 | BSD License |

## npm packages (web app, web chat, omni-flows, omni-voice)

| Package | Version | Licence |
|---|---|---|
| [@babel/runtime](https://www.npmjs.com/package/@babel/runtime) | 7.29.20 | MIT |
| [@codemirror/autocomplete](https://www.npmjs.com/package/@codemirror/autocomplete) | 6.20.4 | MIT |
| [@codemirror/commands](https://www.npmjs.com/package/@codemirror/commands) | 6.11.2 | MIT |
| [@codemirror/lang-javascript](https://www.npmjs.com/package/@codemirror/lang-javascript) | 6.2.5 | MIT |
| [@codemirror/lang-python](https://www.npmjs.com/package/@codemirror/lang-python) | 6.2.1 | MIT |
| [@codemirror/language](https://www.npmjs.com/package/@codemirror/language) | 6.13.1 | MIT |
| [@codemirror/lint](https://www.npmjs.com/package/@codemirror/lint) | 6.9.8 | MIT |
| [@codemirror/search](https://www.npmjs.com/package/@codemirror/search) | 6.7.3 | MIT |
| [@codemirror/state](https://www.npmjs.com/package/@codemirror/state) | 6.7.6 | MIT |
| [@codemirror/streamparser](https://www.npmjs.com/package/@codemirror/streamparser) | 6.0.0 | MIT |
| [@codemirror/view](https://www.npmjs.com/package/@codemirror/view) | 6.44.3 | MIT |
| [@fastify/ajv-compiler](https://www.npmjs.com/package/@fastify/ajv-compiler) | 4.0.9 | MIT |
| [@fastify/deepmerge](https://www.npmjs.com/package/@fastify/deepmerge) | 3.2.4 | MIT |
| [@fastify/error](https://www.npmjs.com/package/@fastify/error) | 4.3.0 | MIT |
| [@fastify/fast-json-stringify-compiler](https://www.npmjs.com/package/@fastify/fast-json-stringify-compiler) | 5.2.0 | MIT |
| [@fastify/forwarded](https://www.npmjs.com/package/@fastify/forwarded) | 3.1.2 | MIT |
| [@fastify/merge-json-schemas](https://www.npmjs.com/package/@fastify/merge-json-schemas) | 0.2.2 | MIT |
| [@fastify/proxy-addr](https://www.npmjs.com/package/@fastify/proxy-addr) | 5.1.3 | MIT |
| [@fontsource-variable/inter](https://www.npmjs.com/package/@fontsource-variable/inter) | 6.0.0 | OFL-1.1 |
| [@fontsource/ibm-plex-sans-arabic](https://www.npmjs.com/package/@fontsource/ibm-plex-sans-arabic) | 6.0.0 | OFL-1.1 |
| [@ioredis/commands](https://www.npmjs.com/package/@ioredis/commands) | 2.4.0 | MIT |
| [@lezer/common](https://www.npmjs.com/package/@lezer/common) | 1.5.7 | MIT |
| [@lezer/highlight](https://www.npmjs.com/package/@lezer/highlight) | 1.2.5 | MIT |
| [@lezer/javascript](https://www.npmjs.com/package/@lezer/javascript) | 1.5.8 | MIT |
| [@lezer/lr](https://www.npmjs.com/package/@lezer/lr) | 1.4.14 | MIT |
| [@lezer/python](https://www.npmjs.com/package/@lezer/python) | 1.1.22 | MIT |
| [@marijn/find-cluster-break](https://www.npmjs.com/package/@marijn/find-cluster-break) | 1.0.4 | MIT |
| [@msgpackr-extract/msgpackr-extract-darwin-arm64](https://www.npmjs.com/package/@msgpackr-extract/msgpackr-extract-darwin-arm64) | 3.0.7 | MIT |
| [@msgpackr-extract/msgpackr-extract-darwin-x64](https://www.npmjs.com/package/@msgpackr-extract/msgpackr-extract-darwin-x64) | 3.0.7 | MIT |
| [@msgpackr-extract/msgpackr-extract-linux-arm](https://www.npmjs.com/package/@msgpackr-extract/msgpackr-extract-linux-arm) | 3.0.7 | MIT |
| [@msgpackr-extract/msgpackr-extract-linux-arm64](https://www.npmjs.com/package/@msgpackr-extract/msgpackr-extract-linux-arm64) | 3.0.7 | MIT |
| [@msgpackr-extract/msgpackr-extract-linux-x64](https://www.npmjs.com/package/@msgpackr-extract/msgpackr-extract-linux-x64) | 3.0.7 | MIT |
| [@msgpackr-extract/msgpackr-extract-win32-x64](https://www.npmjs.com/package/@msgpackr-extract/msgpackr-extract-win32-x64) | 3.0.7 | MIT |
| [@pinojs/redact](https://www.npmjs.com/package/@pinojs/redact) | 0.4.0 | MIT |
| [@reduxjs/toolkit](https://www.npmjs.com/package/@reduxjs/toolkit) | 2.16.0 | MIT |
| [@standard-schema/spec](https://www.npmjs.com/package/@standard-schema/spec) | 1.1.0 | MIT |
| [@standard-schema/utils](https://www.npmjs.com/package/@standard-schema/utils) | 0.3.0 | MIT |
| [@types/cookie](https://www.npmjs.com/package/@types/cookie) | 0.6.0 | MIT |
| [@types/d3-array](https://www.npmjs.com/package/@types/d3-array) | 3.2.2 | MIT |
| [@types/d3-color](https://www.npmjs.com/package/@types/d3-color) | 3.1.3 | MIT |
| [@types/d3-drag](https://www.npmjs.com/package/@types/d3-drag) | 3.0.7 | MIT |
| [@types/d3-ease](https://www.npmjs.com/package/@types/d3-ease) | 3.0.2 | MIT |
| [@types/d3-interpolate](https://www.npmjs.com/package/@types/d3-interpolate) | 3.0.4 | MIT |
| [@types/d3-path](https://www.npmjs.com/package/@types/d3-path) | 3.1.1 | MIT |
| [@types/d3-scale](https://www.npmjs.com/package/@types/d3-scale) | 4.0.9 | MIT |
| [@types/d3-selection](https://www.npmjs.com/package/@types/d3-selection) | 3.0.14 | MIT |
| [@types/d3-shape](https://www.npmjs.com/package/@types/d3-shape) | 3.2.0 | MIT |
| [@types/d3-time](https://www.npmjs.com/package/@types/d3-time) | 3.0.4 | MIT |
| [@types/d3-timer](https://www.npmjs.com/package/@types/d3-timer) | 3.0.2 | MIT |
| [@types/d3-transition](https://www.npmjs.com/package/@types/d3-transition) | 3.0.9 | MIT |
| [@types/d3-zoom](https://www.npmjs.com/package/@types/d3-zoom) | 3.0.9 | MIT |
| [@types/use-sync-external-store](https://www.npmjs.com/package/@types/use-sync-external-store) | 0.0.6 | MIT |
| [@xyflow/react](https://www.npmjs.com/package/@xyflow/react) | 12.12.1 | MIT |
| [@xyflow/system](https://www.npmjs.com/package/@xyflow/system) | 0.0.84 | MIT |
| [abstract-logging](https://www.npmjs.com/package/abstract-logging) | 2.0.1 | MIT |
| [ajv](https://www.npmjs.com/package/ajv) | 8.20.0 | MIT |
| [ajv-formats](https://www.npmjs.com/package/ajv-formats) | 3.0.1 | MIT |
| [atomic-sleep](https://www.npmjs.com/package/atomic-sleep) | 1.0.0 | MIT |
| [avvio](https://www.npmjs.com/package/avvio) | 9.3.1 | MIT |
| [bullmq](https://www.npmjs.com/package/bullmq) | 6.7.16 | MIT |
| [classcat](https://www.npmjs.com/package/classcat) | 5.0.5 | MIT |
| [clsx](https://www.npmjs.com/package/clsx) | 2.1.1 | MIT |
| [codemirror](https://www.npmjs.com/package/codemirror) | 6.0.2 | MIT |
| [cookie](https://www.npmjs.com/package/cookie) | 2.0.2 | MIT |
| [crelt](https://www.npmjs.com/package/crelt) | 1.0.7 | MIT |
| [cron-parser](https://www.npmjs.com/package/cron-parser) | 5.10.7 | MIT |
| [d3-array](https://www.npmjs.com/package/d3-array) | 3.2.5 | ISC |
| [d3-color](https://www.npmjs.com/package/d3-color) | 3.1.1 | ISC |
| [d3-dispatch](https://www.npmjs.com/package/d3-dispatch) | 3.0.2 | ISC |
| [d3-drag](https://www.npmjs.com/package/d3-drag) | 3.0.1 | ISC |
| [d3-ease](https://www.npmjs.com/package/d3-ease) | 3.0.2 | BSD-3-Clause |
| [d3-format](https://www.npmjs.com/package/d3-format) | 3.1.3 | ISC |
| [d3-interpolate](https://www.npmjs.com/package/d3-interpolate) | 3.0.2 | ISC |
| [d3-path](https://www.npmjs.com/package/d3-path) | 3.1.1 | ISC |
| [d3-scale](https://www.npmjs.com/package/d3-scale) | 4.0.3 | ISC |
| [d3-selection](https://www.npmjs.com/package/d3-selection) | 3.0.1 | ISC |
| [d3-shape](https://www.npmjs.com/package/d3-shape) | 3.2.1 | ISC |
| [d3-time](https://www.npmjs.com/package/d3-time) | 3.1.1 | ISC |
| [d3-time-format](https://www.npmjs.com/package/d3-time-format) | 4.1.1 | ISC |
| [d3-timer](https://www.npmjs.com/package/d3-timer) | 3.0.2 | ISC |
| [d3-transition](https://www.npmjs.com/package/d3-transition) | 3.0.2 | ISC |
| [d3-zoom](https://www.npmjs.com/package/d3-zoom) | 3.0.1 | ISC |
| [debug](https://www.npmjs.com/package/debug) | 4.4.3 | MIT |
| [decimal.js-light](https://www.npmjs.com/package/decimal.js-light) | 2.5.1 | MIT |
| [denque](https://www.npmjs.com/package/denque) | 2.1.0 | Apache-2.0 |
| [dequal](https://www.npmjs.com/package/dequal) | 2.0.3 | MIT |
| [detect-libc](https://www.npmjs.com/package/detect-libc) | 2.1.2 | Apache-2.0 |
| [es-toolkit](https://www.npmjs.com/package/es-toolkit) | 1.54.0 | MIT |
| [eventemitter3](https://www.npmjs.com/package/eventemitter3) | 5.0.4 | MIT |
| [fast-decode-uri-component](https://www.npmjs.com/package/fast-decode-uri-component) | 1.0.1 | MIT |
| [fast-deep-equal](https://www.npmjs.com/package/fast-deep-equal) | 3.1.3 | MIT |
| [fast-json-stringify](https://www.npmjs.com/package/fast-json-stringify) | 7.4.1 | MIT |
| [fast-querystring](https://www.npmjs.com/package/fast-querystring) | 1.1.2 | MIT |
| [fast-uri](https://www.npmjs.com/package/fast-uri) | 4.2.4 | BSD-3-Clause |
| [fastify](https://www.npmjs.com/package/fastify) | 5.12.9 | MIT |
| [fastq](https://www.npmjs.com/package/fastq) | 1.20.5 | ISC |
| [find-my-way](https://www.npmjs.com/package/find-my-way) | 9.10.2 | MIT |
| [html-parse-stringify](https://www.npmjs.com/package/html-parse-stringify) | 3.1.0 | MIT |
| [i18next](https://www.npmjs.com/package/i18next) | 26.7.2 | MIT |
| [immer](https://www.npmjs.com/package/immer) | 11.2.14 | MIT |
| [internmap](https://www.npmjs.com/package/internmap) | 2.0.3 | ISC |
| [ioredis](https://www.npmjs.com/package/ioredis) | 6.2.0 | MIT |
| [ipaddr.js](https://www.npmjs.com/package/ipaddr.js) | 2.5.0 | MIT |
| [isolated-vm](https://www.npmjs.com/package/isolated-vm) | 6.2.0 | ISC |
| [jose](https://www.npmjs.com/package/jose) | 5.10.0 | MIT |
| [json-schema-ref-resolver](https://www.npmjs.com/package/json-schema-ref-resolver) | 3.0.1 | MIT |
| [json-schema-traverse](https://www.npmjs.com/package/json-schema-traverse) | 1.0.0 | MIT |
| [jwt-decode](https://www.npmjs.com/package/jwt-decode) | 4.0.0 | MIT |
| [kysely](https://www.npmjs.com/package/kysely) | 0.29.10 | MIT |
| [light-my-request](https://www.npmjs.com/package/light-my-request) | 6.8.4 | BSD-3-Clause |
| [lucide-react](https://www.npmjs.com/package/lucide-react) | 0.468.0 | ISC |
| [luxon](https://www.npmjs.com/package/luxon) | 3.7.2 | MIT |
| [ms](https://www.npmjs.com/package/ms) | 2.1.3 | MIT |
| [msgpackr](https://www.npmjs.com/package/msgpackr) | 2.1.4 | MIT |
| [msgpackr-extract](https://www.npmjs.com/package/msgpackr-extract) | 3.0.7 | MIT |
| [node-abort-controller](https://www.npmjs.com/package/node-abort-controller) | 3.1.1 | MIT |
| [node-gyp-build](https://www.npmjs.com/package/node-gyp-build) | 4.8.4 | MIT |
| [node-gyp-build-optional-packages](https://www.npmjs.com/package/node-gyp-build-optional-packages) | 5.2.2 | MIT |
| [oidc-client-ts](https://www.npmjs.com/package/oidc-client-ts) | 3.5.0 | Apache-2.0 |
| [on-exit-leak-free](https://www.npmjs.com/package/on-exit-leak-free) | 2.1.2 | MIT |
| [pg](https://www.npmjs.com/package/pg) | 8.23.1 | MIT |
| [pg-cloudflare](https://www.npmjs.com/package/pg-cloudflare) | 1.4.1 | MIT |
| [pg-connection-string](https://www.npmjs.com/package/pg-connection-string) | 2.14.1 | MIT |
| [pg-int8](https://www.npmjs.com/package/pg-int8) | 1.0.1 | ISC |
| [pg-pool](https://www.npmjs.com/package/pg-pool) | 3.14.0 | MIT |
| [pg-protocol](https://www.npmjs.com/package/pg-protocol) | 1.16.1 | MIT |
| [pg-types](https://www.npmjs.com/package/pg-types) | 2.2.0 | MIT |
| [pgpass](https://www.npmjs.com/package/pgpass) | 1.0.5 | MIT |
| [pino](https://www.npmjs.com/package/pino) | 10.4.0 | MIT |
| [pino-abstract-transport](https://www.npmjs.com/package/pino-abstract-transport) | 3.0.0 | MIT |
| [pino-std-serializers](https://www.npmjs.com/package/pino-std-serializers) | 7.1.0 | MIT |
| [postgres-array](https://www.npmjs.com/package/postgres-array) | 2.0.0 | MIT |
| [postgres-bytea](https://www.npmjs.com/package/postgres-bytea) | 1.0.1 | MIT |
| [postgres-date](https://www.npmjs.com/package/postgres-date) | 1.0.7 | MIT |
| [postgres-interval](https://www.npmjs.com/package/postgres-interval) | 1.2.0 | MIT |
| [process-warning](https://www.npmjs.com/package/process-warning) | 5.1.1 | MIT |
| [quick-format-unescaped](https://www.npmjs.com/package/quick-format-unescaped) | 4.0.4 | MIT |
| [re2-wasm](https://www.npmjs.com/package/re2-wasm) | 1.0.2 | Apache-2.0 |
| [react](https://www.npmjs.com/package/react) | 19.0.0 | MIT |
| [react-dom](https://www.npmjs.com/package/react-dom) | 19.0.0 | MIT |
| [react-i18next](https://www.npmjs.com/package/react-i18next) | 15.7.4 | MIT |
| [react-is](https://www.npmjs.com/package/react-is) | 17.0.2 | MIT |
| [react-redux](https://www.npmjs.com/package/react-redux) | 9.3.1 | MIT |
| [react-router](https://www.npmjs.com/package/react-router) | 7.1.0 | MIT |
| [real-require](https://www.npmjs.com/package/real-require) | 1.0.0 | MIT |
| [recharts](https://www.npmjs.com/package/recharts) | 3.11.3 | MIT |
| [redis-errors](https://www.npmjs.com/package/redis-errors) | 1.2.0 | MIT |
| [redux](https://www.npmjs.com/package/redux) | 5.0.1 | MIT |
| [redux-thunk](https://www.npmjs.com/package/redux-thunk) | 3.1.0 | MIT |
| [require-from-string](https://www.npmjs.com/package/require-from-string) | 2.0.2 | MIT |
| [reselect](https://www.npmjs.com/package/reselect) | 5.2.0 | MIT |
| [ret](https://www.npmjs.com/package/ret) | 0.5.1 | MIT |
| [reusify](https://www.npmjs.com/package/reusify) | 1.1.0 | MIT |
| [rfdc](https://www.npmjs.com/package/rfdc) | 1.4.1 | MIT |
| [safe-regex2](https://www.npmjs.com/package/safe-regex2) | 5.1.2 | MIT |
| [safe-stable-stringify](https://www.npmjs.com/package/safe-stable-stringify) | 2.5.0 | MIT |
| [scheduler](https://www.npmjs.com/package/scheduler) | 0.25.0 | MIT |
| [secure-json-parse](https://www.npmjs.com/package/secure-json-parse) | 4.1.1 | BSD-3-Clause |
| [semver](https://www.npmjs.com/package/semver) | 7.8.6 | ISC |
| [set-cookie-parser](https://www.npmjs.com/package/set-cookie-parser) | 4.1.0 | MIT |
| [sonic-boom](https://www.npmjs.com/package/sonic-boom) | 4.2.1 | MIT |
| [split2](https://www.npmjs.com/package/split2) | 4.2.0 | ISC |
| [standard-as-callback](https://www.npmjs.com/package/standard-as-callback) | 2.1.0 | MIT |
| [style-mod](https://www.npmjs.com/package/style-mod) | 4.1.5 | MIT |
| [thread-stream](https://www.npmjs.com/package/thread-stream) | 4.2.1 | MIT |
| [tiny-invariant](https://www.npmjs.com/package/tiny-invariant) | 1.3.3 | MIT |
| [toad-cache](https://www.npmjs.com/package/toad-cache) | 3.7.4 | MIT |
| [tslib](https://www.npmjs.com/package/tslib) | 2.9.1 | 0BSD |
| [turbo-stream](https://www.npmjs.com/package/turbo-stream) | 2.4.0 | ISC |
| [undici](https://www.npmjs.com/package/undici) | 6.29.2 | MIT |
| [use-sync-external-store](https://www.npmjs.com/package/use-sync-external-store) | 1.7.0 | MIT |
| [victory-vendor](https://www.npmjs.com/package/victory-vendor) | 38.2.0 | MIT AND ISC AND BSD-3-Clause |
| [void-elements](https://www.npmjs.com/package/void-elements) | 3.1.0 | MIT |
| [w3c-keyname](https://www.npmjs.com/package/w3c-keyname) | 2.2.8 | MIT |
| [xtend](https://www.npmjs.com/package/xtend) | 4.0.2 | MIT |
| [zustand](https://www.npmjs.com/package/zustand) | 5.0.0 | MIT |
