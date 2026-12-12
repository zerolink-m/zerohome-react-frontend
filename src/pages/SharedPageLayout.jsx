const centerStyle = {
  minHeight: '100vh',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 16,
  background: 'var(--bg)',
  color: 'var(--text)',
}

export default function SharedPageLayout({ maxWidth, children }) {
  return (
    <div style={centerStyle}>
      {children ? (
        <div style={{ width: '100%', maxWidth, minWidth: 0, display: 'grid', gap: 24 }}>{children}</div>
      ) : (
        <div role="alert" style={{ fontSize: 13, color: 'var(--muted-text)' }}>Ссылка недействительна</div>
      )}
    </div>
  )
}
