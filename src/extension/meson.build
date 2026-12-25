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

install_data('extension.js', install_dir: extension_dir)
