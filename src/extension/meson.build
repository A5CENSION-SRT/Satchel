configure_file(
  input: 'metadata.json.in',
  output: 'metadata.json',
  configuration: {
    'uuid': uuid,
    'schema_id': schema_id,
    'version': meson.project_version(),
  },
  install_dir: extension_dir,
)

install_data(
  'emoji.json',
  'extension.js',
  'prefs.js',
  'satchel.svg',
  'service.js',
  'stylesheet.css',
  install_dir: extension_dir,
)

foreach dir : ['lib', 'platform', 'shelf', 'ui']
  install_subdir(dir, install_dir: extension_dir)
endforeach
