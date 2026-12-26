project('satchel',
  version: '0.2.0',
  license: 'GPL-3.0-or-later',
  meson_version: '>= 1.1.0',
)

uuid = 'satchel@a5cension-srt.github.io'
schema_id = 'org.gnome.shell.extensions.satchel'
extension_dir = get_option('datadir') / 'gnome-shell' / 'extensions' / uuid

subdir('src/extension')
subdir('data/schemas')
subdir('tests')

summary({
  'UUID': uuid,
  'Install directory': get_option('prefix') / extension_dir,
  'Default shortcuts': get_option('default_shortcuts'),
})
