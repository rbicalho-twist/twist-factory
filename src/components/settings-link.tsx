'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

import { GearSixIcon } from '@phosphor-icons/react'

import { buttonVariants } from '@/components/ui/button'
import { cn } from '@/utils/cn'
import { paths } from '@/utils/paths'

/** The header's way into settings, highlighted while you are there. */
const SettingsLink = () => {
  const active = usePathname().startsWith(paths.settings())
  return (
    <Link
      href={paths.settings()}
      aria-label="Settings"
      aria-current={active ? 'page' : undefined}
      className={cn(
        buttonVariants({ variant: 'ghost', size: 'icon' }),
        'ml-auto',
        active && 'bg-muted text-foreground',
      )}
    >
      <GearSixIcon className="size-5" weight={active ? 'fill' : 'regular'} />
    </Link>
  )
}

export { SettingsLink }
