import { storeFile } from '../../factory/settings'
import { openStore, type Store } from '../../factory/store/store'

// The dashboard's one handle on the factory's store, shared across requests
// and kept across dev-server reloads. All SQL stays in the store module.

const globalForStore = globalThis as { factoryStore?: Store }

export const getStore = (): Store =>
  (globalForStore.factoryStore ??= openStore(storeFile()))
