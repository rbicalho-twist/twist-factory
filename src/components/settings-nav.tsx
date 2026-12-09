'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

import { GitBranchIcon } from '@phosphor-icons/react'

import { cn } from '@/utils/cn'
import { paths } from '@/utils/paths'

/** One entry per settings section. A new section is a sibling route and a line here. */
const SECTIONS = [
  { href: paths.settingsRepos(), label: 'Repos', Icon: GitBranchIcon },
] as const

const SettingsNav = () => {
  const pathname = usePathname()
  return (
    <nav className="flex gap-1 md:flex-col">
      {SECTIONS.map(({ href, label, Icon }) => {
        const active = pathname.startsWith(href)
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'hover:bg-muted flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm',
              active
                ? 'bg-muted text-foreground font-medium'
                : 'text-muted-foreground',
            )}
          >
            <Icon className="size-4" />
            {label}
          </Link>
        )
      })}
    </nav>
  )
}

export { SettingsNav }
