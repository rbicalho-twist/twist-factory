import { redirect } from 'next/navigation'

import { paths } from '@/utils/paths'

/** Settings opens on its first section. */
const SettingsPage = () => redirect(paths.settingsRepos())

export default SettingsPage
