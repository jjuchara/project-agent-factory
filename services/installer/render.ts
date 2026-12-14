type Project = { slug: string, mode: string, services: string[], paths?: Record<string, string> }

export function renderProjectKit(project: Project) {
  const { slug, mode, services } = project
  return [
    { path: 'README.md', text: [
      '# ' + slug,
      '',
      'HeLm mode is ' + mode + '.',
      'Enabled services are ' + services.join(', ') + '.',
      '',
      'Run the pinned HeLm launcher from the active project worktree.',
      'Provider activation is tracked separately in the machine-local installation receipt.',
      '',
    ].join('\n') },
    { path: 'workflows/help.md', text: [
      '# HeLm help', '',
      'Run the pinned launcher with `help` from the current worktree.',
      'Use the returned operation catalogue to find commands available in this scope.',
      '',
    ].join('\n') },
    { path: 'workflows/status.md', text: [
      '# HeLm project status', '',
      'Run the pinned launcher with `project status` from the current worktree.',
      'Report the project and workspace identities and artifact write scope from the response.',
      '',
    ].join('\n') },
  ].map(file => project.paths?.legacy ? { ...file, path: 'runtime/' + file.path } : file)
}
