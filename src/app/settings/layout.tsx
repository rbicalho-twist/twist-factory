import { Container } from '@/components/container'
import { SettingsNav } from '@/components/settings-nav'

const SettingsLayout = ({ children }: { children: React.ReactNode }) => {
  return (
    <Container className="mt-5 flex flex-col gap-6 md:flex-row">
      <aside className="md:w-48 md:shrink-0">
        <h2 className="mb-3 text-lg font-semibold">Settings</h2>
        <SettingsNav />
      </aside>
      <section className="min-w-0 flex-1">{children}</section>
    </Container>
  )
}

export default SettingsLayout
