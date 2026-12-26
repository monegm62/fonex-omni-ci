# The specs run without the JavaScript packages, so there is no Vite build. The pages still render: every
# entry point that is in the source gets a made-up address, and one that is missing raises as on a server.
module ViteManifestWithoutBuild
  private

  def should_build? = false

  def find_manifest_entry(name)
    { 'file' => prefix_vite_asset(name) } if config.root.join(config.source_code_dir, name).file?
  end
end

ViteRuby::Manifest.prepend(ViteManifestWithoutBuild)
