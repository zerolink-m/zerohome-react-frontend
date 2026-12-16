import { version as packageVersion } from '../../package.json'

const buildVersion = import.meta.env.VITE_APP_VERSION?.trim() || packageVersion
export const FRONTEND_VERSION = buildVersion.replace(/^v+/i, '')
export const FRONTEND_API_VERSION = `v${FRONTEND_VERSION}`
