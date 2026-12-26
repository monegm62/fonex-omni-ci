# omni-core: Chatwoot with the Omni engine, for development and for the Docker server.
# A server builds with BUNDLE_WITHOUT=development:test, so nothing that only tests need is in its image.
FROM ruby:3.4.13-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    libpq-dev \
    libyaml-dev \
    libvips \
    git \
    curl \
    postgresql-client \
    nodejs \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV BUNDLE_PATH=/usr/local/bundle \
    RAILS_ENV=development \
    DISABLE_ENTERPRISE=true \
    CW_API_ONLY_SERVER=true \
    RUBY_YJIT_ENABLE=1 \
    BUNDLE_FROZEN=1 \
    APP_VOLUMES="/app/storage /app/tmp /app/log"
ARG BUNDLE_WITHOUT=""
ENV BUNDLE_WITHOUT=$BUNDLE_WITHOUT

COPY Gemfile Gemfile.lock ./
COPY engines/omni_core ./engines/omni_core
RUN gem install bundler -v 2.5.16 && bundle install -j 4

RUN useradd --uid 1000 --create-home app && chown app:app /app
COPY --chown=app:app . .
# log/ and tmp/ are in .dockerignore, but the app writes there at boot
RUN mkdir -p log tmp storage && chown app:app log tmp storage
ENTRYPOINT ["/app/docker-entrypoint-omni.sh"]

EXPOSE 3000
# After a power cut the pid file is still there, and Rails would refuse to start for ever.
CMD ["sh", "-c", "rm -f tmp/pids/server.pid && bundle exec rails db:prepare && bundle exec rails server -b 0.0.0.0 -p 3000"]
