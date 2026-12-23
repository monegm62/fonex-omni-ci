# Runs the shell steps of one job of .github/workflows/ci.yml inside a container, so a server
# test run cannot drift from CI. Called by "fonex-deploy.sh test". Only the DB and Redis addresses differ.
# Usage: ruby run-ci-job.rb <repo dir> <job> [spec path]
require 'yaml'

repo, name, only = ARGV
job = YAML.safe_load(File.read("#{repo}/.github/workflows/ci.yml"), aliases: true).fetch('jobs').fetch(name)
env = (job['env'] || {}).transform_values(&:to_s)
env.merge!('POSTGRES_HOST' => 'fonex-test-postgres', 'POSTGRES_PORT' => '5432', 'REDIS_URL' => 'redis://fonex-test-redis:6379/0')
env.merge!('BUNDLE_PATH' => '/usr/local/bundle', 'CW_API_ONLY_SERVER' => nil)
steps = job.fetch('steps')
steps = steps.drop(steps.index { |step| step['run'].to_s.include?('bundle install') } || abort('no "bundle install" step'))
steps = steps.select { |step| step['run'] }
steps = steps.reject { |step| step['run'].include?('rubocop') } if only

results = steps.map do |step|
  script = step['run']
  script = script.gsub(/^(\s*bundle exec rspec)\s.*$/) { "#{Regexp.last_match(1)} #{only}" } if only
  title = step['name'] || script.lines.first.strip
  puts "==> #{title}"
  started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
  # quiet unless it fails: the migration step alone prints thousands of lines
  log = "/tmp/step.log"
  ok = system(env, 'bash', '-eo', 'pipefail', '-c', script, chdir: "#{repo}/#{job.dig('defaults', 'run', 'working-directory')}", out: log, err: %i[child out])
  puts File.readlines(log).last(script.include?('rspec') || !ok ? 80 : 3)
  [ok, title, (Process.clock_gettime(Process::CLOCK_MONOTONIC) - started).round]
end

puts '', "SUMMARY #{name}#{" (only #{only}: the coverage gate does not apply)" if only}"
results.each { |ok, title, seconds| puts "  #{ok ? 'OK  ' : 'FAIL'} #{seconds}s  #{title}" }
exit results.all?(&:first)
