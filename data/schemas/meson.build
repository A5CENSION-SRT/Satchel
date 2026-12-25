if get_option('default_shortcuts')
  shortcuts = {
    'open_clipboard': '<Super>x',
    'open_picker': '<Super>period',
    'copy_screen_text': '<Super><Shift>x',
    'paste_next': '<Super><Shift>v',
    'toggle_shelf': '<Super><Shift>d',
  }
else
  shortcuts = {}
endif

schema_conf = configuration_data({'schema_id': schema_id})
foreach key : ['open_clipboard', 'open_picker', 'copy_screen_text', 'paste_next', 'toggle_shelf']
  accel = shortcuts.get(key, '')
  # GVariant string arrays; angle brackets must be escaped for XML.
  schema_conf.set(key, accel == '' ? '[]'
    : '[\'' + accel.replace('<', '&lt;').replace('>', '&gt;') + '\']')
endforeach

schema = configure_file(
  input: schema_id + '.gschema.xml.in',
  output: schema_id + '.gschema.xml',
  configuration: schema_conf,
  install_dir: extension_dir / 'schemas',
)

custom_target('compile-schemas',
  input: schema,
  output: 'gschemas.compiled',
  command: [
    find_program('glib-compile-schemas'),
    '--strict',
    '--targetdir=@OUTDIR@',
    meson.current_build_dir(),
  ],
  build_by_default: true,
  install: true,
  install_dir: extension_dir / 'schemas',
)
