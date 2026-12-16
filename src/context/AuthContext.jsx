import { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react'
import * as authStore from '../api/authStore'
import * as authApi from '../api/auth'
import { getMe } from '../api/users'
import { loadProfileSnapshot, saveProfileSnapshot } from '../api/snapshots'

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [state, setState] = useState(authStore.getState)
  const [profile, setProfile] = useState(() => loadProfileSnapshot(authStore.getState().uid))
  useEffect(() => authStore.subscribe(setState), [])

  const request = useRef(null)
  const [profileFailed, setProfileFailed] = useState(false)
  const refreshProfile = useCallback(async ({ force = false } = {}) => {
    const token = authStore.getAccessToken()
    if (!token) return null
    if (!force && request.current?.token === token) return request.current.promise
    const current = { token }
    request.current = current
    const active = () => request.current === current && authStore.getAccessToken() === token
    current.promise = getMe().then(me => {
      if (!active()) return null
      if (!me) throw new Error('Профиль недоступен')
      authStore.setIdentity({ uid: me.id, role: me.role, email: me.email }, token)
      setProfile(me)
      setProfileFailed(false)
      saveProfileSnapshot(me.id, me)
      return me
    }).catch(() => {
      if (active()) setProfileFailed(true)
      return null
    }).finally(() => {
      if (request.current === current) request.current = null
    })
    return current.promise
  }, [])

  useEffect(() => {
    const currentUid = state.uid
    setProfile(p => p?.id === currentUid ? p : loadProfileSnapshot(currentUid))
    if (!state.isAuthenticated) setProfile(null)
  }, [state.uid, state.isAuthenticated])

  useEffect(() => {
    if (state.accessToken) refreshProfile()
    else setProfileFailed(false)
  }, [state.accessToken, refreshProfile])

  useEffect(() => {
    if (authStore.getLegacyToken() && !authStore.getAccessToken()) {
      authApi.exchangeAccess().then(() => refreshProfile()).catch(() => {})
    }
  }, [refreshProfile])

  useEffect(() => {
    const retry = () => {
      if (authStore.getAccessToken() && (profileFailed || authStore.getState().uid == null)) refreshProfile()
      if (authStore.getLegacyToken() && !authStore.getAccessToken()) authApi.exchangeAccess().catch(() => {})
    }
    window.addEventListener('zc:network-recovered', retry)
    window.addEventListener('focus', retry)
    return () => {
      window.removeEventListener('zc:network-recovered', retry)
      window.removeEventListener('focus', retry)
    }
  }, [refreshProfile, profileFailed])

  const login = useCallback(async (email, password) => {
    const data = await authApi.login({ email, password })
    authStore.setBearer(data.token, { email: email.trim().toLowerCase() })
    return refreshProfile() // при временной сетевой ошибке bearer остаётся сохранённым
  }, [refreshProfile])

  const register = useCallback(async (fields) => {
    const data = await authApi.register(fields)
    authStore.setBearer(data.token, { uid: data.user?.id, email: fields.email.trim().toLowerCase() })
    await refreshProfile()
    return data
  }, [refreshProfile])

  const logout = useCallback(async () => {
    const token = authStore.getAccessToken()
    try { if (token) await authApi.logout() } catch { /* локальный выход даже при недоступном сервере */ }
    authStore.clear(token)
  }, [])

  return <AuthContext.Provider value={{ ...state, initializing: false, profile, profileFailed, refreshProfile, login, register, logout }}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth должен использоваться внутри AuthProvider')
  return ctx
}
