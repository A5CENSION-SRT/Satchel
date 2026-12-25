# Making the files of a release needs no tests.
gjs = find_program('gjs', required: false)
if not gjs.found()
  subdir_done()
endif

foreach name : ['actions', 'backup', 'parts', 'pasteStack', 'phone', 'project', 'search', 'store']
  test(name, gjs, args: ['-m', files('unit' / name + '.js')], suite: 'unit')
endforeach

# Each one starts its own headless Shell. Use `--num-processes 3` at most: more
# can use up the system's limit on file monitors.
foreach name : [
  'clipboard', 'extension', 'lifecycle', 'paste', 'popup', 'prefs', 'scaled',
  'screenText', 'shelf', 'shelfKeyboard', 'shortcuts', 'stress',
]
  test(name, files('shell/run.sh'),
    args: [files('shell' / name + '.js'), meson.project_build_root()],
    suite: 'shell',
    # In these, IBus has to notice a changed setting, which takes a file monitor,
    # or time is measured.
    is_parallel: name not in ['extension', 'shortcuts', 'stress'],
    # Meson would fill freed memory otherwise, which spoils the time measurements.
    env: {'MALLOC_PERTURB_': '0'},
    timeout: 150,
  )
endforeach

# The files that people download. These need Git, zip and dpkg.
test('releaseFiles', files('release.sh'), args: 'contents', suite: 'release')
test('releaseRun', files('release.sh'), args: 'run', suite: 'release', timeout: 150)
