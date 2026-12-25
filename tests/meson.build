gjs = find_program('gjs')

foreach name : ['actions', 'backup', 'pasteStack', 'phone', 'search', 'store']
  test(name, gjs, args: ['-m', files('unit' / name + '.js')], suite: 'unit')
endforeach

# Each one starts its own headless Shell. Use `--num-processes 3` at most: more
# can use up the system's limit on file monitors.
foreach name : [
  'clipboard', 'extension', 'paste', 'popup', 'prefs', 'screenText',
  'shelf', 'shelfKeyboard', 'shortcuts',
]
  test(name, files('shell/run.sh'),
    args: [files('shell' / name + '.js'), meson.project_build_root()],
    suite: 'shell',
    # IBus has to notice a changed setting, which takes a file monitor.
    is_parallel: name != 'shortcuts',
    timeout: 120,
  )
endforeach
