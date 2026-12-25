import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, sep } from 'node:path'

export function artifactPath(folder: string, input: string) {
  const root = realpathSync.native(folder)
  const file = realpathSync.native(isAbsolute(input) ? input : root + sep + input)
  const fromRoot = relative(root, file)
  if (isAbsolute(fromRoot) || fromRoot === '..' || fromRoot.startsWith('..' + sep)) {
    throw new Error('CORE_ARTIFACT_OUTSIDE')
  }
  if (!statSync(file).isFile()) throw new Error('CORE_ARTIFACT_NOT_FILE')
  return file
}
