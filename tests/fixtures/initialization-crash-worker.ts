import { prepareStorage } from '../../src/backend/storage/layout.js'
import { acquireInstanceWriterOwnership } from '../../src/backend/storage/ownership.js'
import { beginInitialization, __setInitializationTestHooksForTesting } from '../../src/backend/storage/initialization.js'
import { completeNewInstanceInitialization } from '../../src/backend/storage/initializationRuntime.js'

const [userData, migrations, crashStep] = process.argv.slice(2)
if (!userData || !migrations || !crashStep) throw new Error('Missing crash worker arguments')
void (async () => {
  const paths = await prepareStorage(userData)
  await acquireInstanceWriterOwnership(paths.vault, paths.data)
  __setInitializationTestHooksForTesting({ checkpoint: step => {
    if (step === crashStep) process.kill(process.pid, 'SIGKILL')
  } })
  const intent = await beginInitialization(paths)
  await completeNewInstanceInitialization(paths, migrations, intent)
  process.exit(0)
})()
