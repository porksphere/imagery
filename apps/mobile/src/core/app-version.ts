import Constants from 'expo-constants'
import { Platform } from 'react-native'
import { ImageryMedia } from '../../modules/imagery-media'

const bundle = ImageryMedia?.bundleVersion?.()

/** The version CI stamped into the build; the app config's in a development run. */
export const APP_VERSION = bundle?.version || Constants.expoConfig?.version || '0'
export const APP_BUILD = bundle?.build || null

/** How the app names itself to its server (docs/RELEASES.md → Who is asking): `0.2.0.14 (iOS; 812)`. */
export const APP_NAME = `${APP_VERSION} (${Platform.OS === 'ios' ? 'iOS' : 'Android'}${APP_BUILD ? `; ${APP_BUILD}` : ''})`
