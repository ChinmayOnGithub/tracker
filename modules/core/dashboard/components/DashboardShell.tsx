import React, { useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  LayoutDashboard,
  CalendarDays,
  CheckSquare,
  BookOpen,
  CalendarX,
  FileText,
  Settings,
  Menu,
  X,
  LogOut,
  Sun,
  Moon,
  Scale,
  Link2,
  Search,
  Sparkles,
  Crown,
} from 'lucide-react'
import { Button } from '@/design-system'
import { isAuthorizedUserEmail } from '@/lib/constants'
import { QuickAppearancePopover } from '@/components/QuickAppearancePopover'
import { useEntitlements } from '@/lib/context/EntitlementContext'
import { canAccessModulePolicy, TrackerModuleKey } from '@/lib/auth-policy'

export interface NavigationItem {
  id: string
  label: string
  icon: React.ComponentType<{ className?: string }>
}

interface DashboardShellProps {
  children: React.ReactNode
  activeTab: string
  onTabChange: (id: string) => void
  user: { username: string; email?: string | null; isOwner?: boolean } | null
  onLogout: () => void
  theme: 'light' | 'dark'
  onToggleTheme: () => void
  onOpenSearch?: () => void
  guestPermissions?: Record<string, boolean>
}

export const DashboardShell: React.FC<DashboardShellProps> = ({
  children,
  activeTab,
  onTabChange,
  user,
  onLogout,
  theme,
  onToggleTheme,
  onOpenSearch,
  guestPermissions: initialGuestPerms
}) => {
  const [isSidebarOpen, setIsSidebarOpen] = useState(false)
  const [isMoreOpen, setIsMoreOpen] = useState(false)
  const [isDesktopMoreOpen, setIsDesktopMoreOpen] = useState(true)
  const router = useRouter()
  const { isPro, entitlements, isLoading: entitlementLoading } = useEntitlements()

  // Module visibility config (Safe hydration check on mount)
  const [visibleModules, setVisibleModules] = React.useState<Record<string, boolean>>(() => {
    const defaults = {
      today: true,
      calendar: true,
      activities: true,
      journal: true,
      leave: true,
      weight: true,
      links: true,
      documents: true,
      settings: true,
    }
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('personal_modules_visibility')
      if (saved) {
        try {
          return { ...defaults, ...JSON.parse(saved) }
        } catch (e) {
          console.error(e)
        }
      }
    }
    return defaults
  })

  React.useEffect(() => {
    const handleSettingsUpdate = () => {
      const updated = localStorage.getItem('personal_modules_visibility')
      if (updated) {
        try {
          setVisibleModules(prev => ({ ...prev, ...JSON.parse(updated) }))
        } catch (e) {
          console.error(e)
        }
      }
    }
    window.addEventListener('personal_settings_changed', handleSettingsUpdate)
    return () => window.removeEventListener('personal_settings_changed', handleSettingsUpdate)
  }, [])

  const isOwner = user?.username === 'admin' || (user as { isOwner?: boolean })?.isOwner === true || isAuthorizedUserEmail(user?.email || user?.username)

  // Use passed guest permissions or fallback to defaults
  const [guestPerms, setGuestPerms] = React.useState<Record<string, boolean>>(() => initialGuestPerms || {
    today: false,
    calendar: false,
    activities: false,
    journal: false,
    leave: false,
    weight: false,
    links: false,
    documents: false,
    settings: true,
  })
  const [prevInitialPerms, setPrevInitialPerms] = React.useState(initialGuestPerms)
  if (initialGuestPerms !== prevInitialPerms) {
    setPrevInitialPerms(initialGuestPerms)
    if (initialGuestPerms) {
      setGuestPerms(initialGuestPerms)
    }
  }

  React.useEffect(() => {
    const fetchPerms = () => {
      if (!isOwner) {
        import('@/app/actions/settings').then(mod => {
          mod.getGuestPermissionsAction().then(res => {
            if (res.success && res.permissions) {
              setGuestPerms(res.permissions)
            }
          })
        })
      }
    }
    if (!initialGuestPerms) {
      fetchPerms()
    }
    window.addEventListener('personal_settings_changed', fetchPerms)
    return () => window.removeEventListener('personal_settings_changed', fetchPerms)
  }, [isOwner, initialGuestPerms])

  // P1 Proactive Page Route Prefetching:
  // Warm up Next.js route bundles on mount so navigating to any tab is instantaneous
  React.useEffect(() => {
    const routes = [
      '/',
      '/calendar',
      '/activities',
      '/journal',
      '/notes',
      '/leave',
      '/weight',
      '/links',
      '/documents',
      '/settings'
    ]
    // Use requestIdleCallback or small delay to avoid competing with initial hydration
    const timer = setTimeout(() => {
      routes.forEach(route => {
        try {
          router.prefetch(route)
        } catch (_) {}
      })
    }, 150)
    return () => clearTimeout(timer)
  }, [router])

  const allNavItems: NavigationItem[] = [
    { id: 'today', label: 'Today', icon: LayoutDashboard },
    { id: 'calendar', label: 'Calendar', icon: CalendarDays },
    { id: 'activities', label: 'Activities', icon: CheckSquare },
    { id: 'journal', label: 'Journal', icon: BookOpen },
    { id: 'notes', label: 'Notes', icon: FileText },
    { id: 'leave', label: 'Time Off', icon: CalendarX },
    { id: 'weight', label: 'Weight', icon: Scale },
    { id: 'links', label: 'Link Library', icon: Link2 },
    { id: 'documents', label: 'Secure Vault', icon: FileText },
    { id: 'settings', label: 'Settings', icon: Settings },
  ]

  const canAccess = React.useCallback(
    (moduleId: string) => {
      return canAccessModulePolicy(user, moduleId as TrackerModuleKey, guestPerms, entitlements)
    },
    [user, guestPerms, entitlements]
  )

  // Keep every registered module discoverable in navigation. Authorization remains
  // enforced by canAccess here and by the server route guard on direct navigation.
  // Keep the desktop sidebar governed by the existing module visibility setting.
  const navItems = allNavItems.filter(item => {
    if (!canAccess(item.id)) return false
    return visibleModules[item.id] !== false
  })

  const bottomNavItems = [
    { id: 'today', label: 'Today', icon: LayoutDashboard },
    { id: 'calendar', label: 'Calendar', icon: CalendarDays },
    { id: 'journal', label: 'Journal', icon: BookOpen },
    { id: 'notes', label: 'Notes', icon: FileText },
    { id: 'settings', label: 'Settings', icon: Settings },
  ].filter(item => canAccess(item.id) && visibleModules[item.id] !== false)

  // Modules hidden from the main navigation remain discoverable in More.
  // Only exclude items that are actually rendered in the mobile bottom bar.
  // Journal and Notes are not pinned there, so they must remain available in More.
  const moreNavItems = allNavItems.filter(item =>
    !['today', 'calendar', 'settings'].includes(item.id) &&
    canAccess(item.id)
  )

  // Desktop More is a discovery area, not a replacement for the existing sidebar.
  // Keep Journal and Notes discoverable here even when they are also pinned in navigation.
  const desktopMoreNavItems = allNavItems.filter(item =>
    !['today', 'calendar', 'settings'].includes(item.id) &&
    canAccess(item.id) &&
    (['journal', 'notes'].includes(item.id) || !navItems.some(navItem => navItem.id === item.id))
  )

  const currentItem = allNavItems.find(item => item.id === activeTab)

  return (
    <div className="flex h-screen bg-[var(--color-bg-base)] overflow-hidden font-sans relative">
      {/* Mobile Sidebar Back-drop Overlay */}
      {isSidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 backdrop-blur-xs lg:hidden"
          onClick={() => setIsSidebarOpen(false)}
        />
      )}

      {/* Navigation Sidebar (Desktop & Mobile drawer) */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex flex-col w-64 bg-[var(--color-bg-surface)] border-r border-[var(--color-border)] transform transition-transform duration-200 lg:translate-x-0 lg:static lg:inset-auto ${isSidebarOpen ? 'translate-x-0' : '-translate-x-full'
          }`}
      >
        {/* Sidebar Header */}
        <div className="px-6 py-4 border-b border-[var(--color-border)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-[var(--radius-sm)] bg-[var(--color-primary)] flex items-center justify-center text-white font-black text-sm">
              T
            </div>
            <span className="text-sm font-extrabold text-[var(--color-text-main)] tracking-tight">
              Tracker
            </span>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => setIsSidebarOpen(false)}
            icon={<X className="w-4 h-4" />}
            className="lg:hidden"
            aria-label="Close sidebar"
          />
        </div>

        {/* Navigation list */}
        <nav className="flex-1 px-4 py-4 space-y-1 overflow-y-auto">
          {navItems.map(item => {
            const IconComponent = item.icon
            const isActive = activeTab === item.id

            return (
              <button
                key={item.id}
                onClick={() => {
                  onTabChange(item.id)
                  setIsSidebarOpen(false)
                }}
                onMouseEnter={() => {
                  const route = item.id === 'today' ? '/' : `/${item.id}`
                  router.prefetch(route)
                }}
                className={`w-full flex items-center gap-3 px-3 py-1.75 text-xs font-medium rounded-[var(--radius-md)] transition-all duration-[var(--motion-duration-fast)] cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--focus-ring)] ${isActive
                    ? 'bg-[var(--accent)] text-[var(--foreground)] border border-[var(--border)] font-semibold'
                    : 'text-[var(--muted-foreground)] hover:bg-[var(--accent)]/50 hover:text-[var(--foreground)] border border-transparent'
                  }`}
              >
                <IconComponent className={`w-3.75 h-3.75 transition-colors ${isActive ? 'text-[var(--primary)]' : 'text-[var(--muted-foreground)]'}`} />
                <span>{item.label}</span>
              </button>
            )
          })}

          {desktopMoreNavItems.length > 0 && (
            <div className="mt-3 pt-3 border-t border-[var(--color-border)]">
              <button
                type="button"
                onClick={() => setIsDesktopMoreOpen(open => !open)}
                aria-expanded={isDesktopMoreOpen}
                className="w-full flex items-center justify-between px-3 py-2 text-xs font-semibold text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] rounded-[var(--radius-md)] hover:bg-[var(--color-accent)]/50 transition-colors"
              >
                <span>More</span>
                <span className="text-[10px]">{isDesktopMoreOpen ? '−' : '+'}</span>
              </button>
              {isDesktopMoreOpen && (
                <div className="mt-1 space-y-1">
                  {desktopMoreNavItems.map(item => {
                    const IconComponent = item.icon
                    const isActive = activeTab === item.id
                    return (
                      <button
                        key={`more-${item.id}`}
                        type="button"
                        onClick={() => onTabChange(item.id)}
                        onMouseEnter={() => router.prefetch(`/${item.id}`)}
                        className={`w-full flex items-center gap-3 px-3 py-1.75 text-xs font-medium rounded-[var(--radius-md)] transition-colors ${isActive
                          ? 'bg-[var(--accent)] text-[var(--foreground)] border border-[var(--border)] font-semibold'
                          : 'text-[var(--muted-foreground)] hover:bg-[var(--accent)]/50 hover:text-[var(--foreground)] border border-transparent'
                        }`}
                      >
                        <IconComponent className="w-3.75 h-3.75" />
                        <span>{item.label}</span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )}
        </nav>

        {/* User Info & Footer Settings */}
        <div className="p-4 border-t border-[var(--color-border)] flex flex-col gap-2">
          {/* Subscription CTA / Pro Status */}
          {!entitlementLoading && (
            isPro ? (
              <div className="w-full flex items-center gap-2 px-3 py-1.75 text-xs font-semibold rounded-[var(--radius-md)] bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                <Crown className="w-3.5 h-3.5 shrink-0" />
                <span>Pro Active</span>
                <span className="ml-auto text-[10px] font-bold text-amber-500/70">✓</span>
              </div>
            ) : (
              <button
                onClick={() => router.push('/pricing')}
                className="w-full flex items-center justify-between px-3 py-1.75 text-xs font-semibold rounded-[var(--radius-md)] bg-[var(--primary)]/10 text-[var(--primary)] hover:bg-[var(--primary)]/20 transition-all duration-150 cursor-pointer border border-[var(--primary)]/20"
              >
                <div className="flex items-center gap-2">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Upgrade to Pro</span>
                </div>
                <span className="text-[10px] font-bold bg-[var(--primary)] text-[var(--primary-foreground)] px-1.5 py-0.5 rounded-full">₹29</span>
              </button>
            )
          )}
          {user && (
            <div className="flex items-center justify-between px-2">
              <span className="text-[10px] font-bold text-[var(--color-text-muted)] truncate max-w-[100px]">
                {user.username}
              </span>
              <div className="flex items-center gap-1">
                <QuickAppearancePopover />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={onToggleTheme}
                  title={`Switch to ${theme === 'dark' ? 'Light' : 'Dark'} Mode`}
                  icon={theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                  aria-label="Toggle theme"
                />
              </div>
            </div>
          )}
          <Button
            variant="danger"
            size="sm"
            onClick={onLogout}
            icon={<LogOut className="w-4 h-4" />}
            className="w-full justify-start font-semibold"
          >
            Logout
          </Button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Navigation Header (Desktop) */}
        <header className="hidden lg:flex h-14 bg-[var(--color-bg-surface)] border-b border-[var(--color-border)] items-center justify-between px-4 lg:px-6 z-30 shrink-0 gap-4">
          <div className="flex items-center gap-4 shrink-0">
            <h1 className="text-sm font-bold text-[var(--color-text-main)] tracking-tight">
              {currentItem?.label || 'Dashboard'}
            </h1>
          </div>

          {/* Master Search Bar (Global Instant Search) */}
          <div className="flex-1 max-w-md mx-auto">
            <button
              type="button"
              onClick={onOpenSearch}
              className="w-full flex items-center justify-between gap-3 px-3.5 py-1.5 bg-[var(--color-bg-base)] hover:bg-[var(--color-accent)] border border-[var(--color-border)] hover:border-[var(--color-primary)] rounded-[var(--radius-md)] text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] transition-all duration-150 shadow-2xs group cursor-pointer"
            >
              <div className="flex items-center gap-2.5 truncate">
                <Search className="w-3.5 h-3.5 text-[var(--color-text-muted)] group-hover:text-[var(--color-primary)] shrink-0 transition-colors" />
                <span className="truncate font-medium">Search notes, tasks, journal, files...</span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 text-[10px] font-bold font-mono text-[var(--color-text-muted)] bg-[var(--color-bg-surface)] border border-[var(--color-border)] rounded-[var(--radius-xs)] shadow-3xs">
                  ⌘K
                </kbd>
              </div>
            </button>
          </div>

          {/* Header Action Date Info */}
          <div className="flex items-center gap-3 text-[11px] font-semibold text-[var(--color-text-muted)] shrink-0">
            <span>{new Date().toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</span>
          </div>
        </header>

        {/* Dashboard Workspace */}
        <main className="flex-1 overflow-y-auto p-4 lg:p-6 pb-28 lg:pb-6">
          <div className="max-w-7xl mx-auto w-full">
            {children}
          </div>
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar */}
      <nav
        className="fixed bottom-0 inset-x-0 z-40 lg:hidden h-[72px] bg-[var(--color-bg-surface)]/95 backdrop-blur-xl border-t border-[var(--color-border)] shadow-[0_-10px_30px_-24px_rgba(15,23,42,0.45)] pb-safe"
        aria-label="Mobile navigation"
      >
        <div className="relative mx-auto grid h-full max-w-md grid-cols-5 items-center px-2">
          {[
            bottomNavItems.find(item => item.id === 'today'),
            bottomNavItems.find(item => item.id === 'calendar'),
          ].filter(Boolean).map(item => {
            const Item = item!
            const IconComponent = Item.icon
            const isActive = activeTab === Item.id
            return (
              <button
                key={Item.id}
                onClick={() => onTabChange(Item.id)}
                className={`flex h-full flex-col items-center justify-center gap-1 text-[10px] font-semibold transition-colors ${isActive ? 'text-[var(--color-primary)]' : 'text-[var(--color-text-muted)]'}`}
                aria-label={Item.label}
              >
                <IconComponent className="h-5 w-5" />
                <span>{Item.label}</span>
              </button>
            )
          })}

          <button
            type="button"
            onClick={onOpenSearch}
            className="absolute left-1/2 top-1/2 grid h-12 w-12 -translate-x-1/2 -translate-y-[62%] place-items-center rounded-full bg-[var(--color-primary)] text-[var(--color-primary-foreground)] shadow-[0_8px_24px_-8px_rgba(225,29,72,0.7)] ring-4 ring-[var(--color-bg-surface)] transition-transform active:scale-95"
            title="Master Search"
            aria-label="Open Master Search"
          >
            <Search className="h-5 w-5" />
          </button>

          <div className="col-span-1" aria-hidden="true" />

          {[
            bottomNavItems.find(item => item.id === 'settings'),
          ].filter(Boolean).map(item => {
            const Item = item!
            const IconComponent = Item.icon
            const isActive = activeTab === Item.id
            return (
              <button
                key={Item.id}
                onClick={() => onTabChange(Item.id)}
                className={`flex h-full flex-col items-center justify-center gap-1 text-[10px] font-semibold transition-colors ${isActive ? 'text-[var(--color-primary)]' : 'text-[var(--color-text-muted)]'}`}
                aria-label={Item.label}
              >
                <IconComponent className="h-5 w-5" />
                <span>{Item.label}</span>
              </button>
            )
          })}

          <button
            type="button"
            onClick={() => setIsMoreOpen(true)}
            className={`flex h-full flex-col items-center justify-center gap-1 text-[10px] font-semibold transition-colors ${isMoreOpen || moreNavItems.some(n => n.id === activeTab) ? 'text-[var(--color-primary)]' : 'text-[var(--color-text-muted)]'}`}
            title="More modules"
            aria-label="Open more modules"
          >
            <Menu className="h-5 w-5" />
            <span>More</span>
          </button>
        </div>
      </nav>

      {/* Mobile "More" Bottom Sheet Menu */}
      {isMoreOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex flex-col justify-end">
          {/* Backdrop */}
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-xs transition-opacity"
            onClick={() => setIsMoreOpen(false)}
          />
          {/* Bottom Sheet Panel */}
          <div className="relative bg-[var(--color-bg-surface)] border-t border-[var(--color-border)] rounded-t-3xl p-5 pb-8 space-y-4 shadow-2xl z-10 animate-fade-in-up max-h-[70vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-2 border-b border-[var(--color-border)]/50">
              <h3 className="text-xs font-black uppercase tracking-wider text-[var(--color-text-muted)]">More Modules</h3>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={() => setIsMoreOpen(false)}
                icon={<X className="w-4 h-4" />}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              {moreNavItems.map(item => {
                const IconComponent = item.icon
                const isActive = activeTab === item.id
                return (
                  <Button
                    key={item.id}
                    variant={isActive ? 'primary' : 'secondary'}
                    size="sm"
                    onClick={() => {
                      onTabChange(item.id)
                      setIsMoreOpen(false)
                    }}
                    onMouseEnter={() => {
                      const route = item.id === 'today' ? '/' : `/${item.id}`
                      router.prefetch(route)
                    }}
                    icon={<IconComponent className="w-4.5 h-4.5" />}
                    className="w-full justify-start"
                  >
                    {item.label}
                  </Button>
                )
              })}
            </div>

            <div className="pt-4 border-t border-[var(--color-border)] flex flex-col gap-3">
              {user && (
                <div className="flex items-center justify-between px-2 text-xs font-semibold text-[var(--color-text-muted)]">
                  <span>Logged in as: {user.username}</span>
                  <div className="flex items-center gap-1.5">
                    <QuickAppearancePopover />
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={onToggleTheme}
                      icon={theme === 'dark' ? <Sun className="w-4 h-4 text-amber-500" /> : <Moon className="w-4 h-4 text-blue-500" />}
                    />
                  </div>
                </div>
              )}
              <Button
                variant="danger"
                size="sm"
                onClick={() => {
                  setIsMoreOpen(false)
                  onLogout()
                }}
                icon={<LogOut className="w-4 h-4" />}
                className="w-full"
              >
                Logout
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

