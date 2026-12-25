# Local development Dockerfile for Chatwoot + Omni:: Engine (dev only; production is native systemd)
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
    RUBY_YJIT_ENABLE=1

COPY Gemfile Gemfile.lock ./
COPY engines/omni_core ./engines/omni_core
RUN gem install bundler -v 2.5.16 && bundle install -j 4

COPY . .
# log/ is in .dockerignore, but the app writes log/<env>.log at boot
RUN mkdir -p log

EXPOSE 3000
# After a power cut the pid file is still there, and Rails would refuse to start for ever.
CMD ["sh", "-c", "rm -f tmp/pids/server.pid && bundle exec rails db:prepare && bundle exec rails server -b 0.0.0.0 -p 3000"]
