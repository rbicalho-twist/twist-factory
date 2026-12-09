import Link from 'next/link'

import { RocketIcon } from '@phosphor-icons/react/ssr'

import { Container } from '@/components/container'
import { SettingsLink } from '@/components/settings-link'
import { paths } from '@/utils/paths'

const Header = () => {
  return (
    <nav className="bg-background fixed top-0 right-0 left-0 z-20 h-10 w-full border-b">
      <Container className="flex h-full items-center">
        <Link href={paths.home()} className="flex items-center gap-2">
          <RocketIcon className="size-5" />
          <h1 className="font-bold">Twist Factory</h1>
        </Link>
        <SettingsLink />
      </Container>
    </nav>
  )
}

export { Header }
