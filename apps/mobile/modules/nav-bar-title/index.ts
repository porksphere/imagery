import { requireNativeView, requireOptionalNativeModule } from 'expo'
import type { ComponentType } from 'react'
import type { ViewProps } from 'react-native'

export type NavBarTitleProps = ViewProps & {
  /** Under the title, as Photos counts a grid's items. */
  subtitle?: string
  /** The bar drawn dark while this screen is on top, for a page of photos under a dark shade. */
  dark?: boolean
  /** The large title on the bar's own row; on unless a screen titles itself some other way. */
  inline?: boolean
  /** The page's list's top edge effect under the bar; left to the system when not given. */
  topEdge?: 'automatic' | 'soft' | 'hard' | 'hidden'
  /** The bar stays put as the page scrolls, never minimizing (iOS 27), as Photos keeps a grid's. */
  keepBar?: boolean
}

/**
 * A zero-size view in a page that titles its screen as Photos titles a grid: the large title on the
 * bar's own row (UIKit's `inline` mode, which react-native-screens never sets), a subtitle under
 * it, the bar dark over the photos, and the list's edge effect under the bar. Null where the module isn't in the build; the screen then
 * keeps the library's large title.
 */
export const NavBarTitle: ComponentType<NavBarTitleProps> | null = requireOptionalNativeModule('NavBarTitle')
  ? requireNativeView<NavBarTitleProps>('NavBarTitle')
  : null

/**
 * A zero-size view that lets the modal it is in decide the status bar, so the photo viewer's page
 * can hide it with `statusBarHidden`. Null where the module isn't in the build.
 */
export const StatusBarCapture: ComponentType<ViewProps> | null = requireOptionalNativeModule('StatusBarCapture')
  ? requireNativeView<ViewProps>('StatusBarCapture')
  : null
