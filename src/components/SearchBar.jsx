import { useState } from 'react'
import Button from './Button'

const selectStyle = {
  background: 'var(--w05)',
  border: '1px solid var(--w10)',
  borderRadius: 10,
  color: 'var(--text)',
  fontSize: 12,
  padding: '8px 10px',
  fontFamily: "'JetBrains Mono', monospace",
}

const inputStyle = {
  ...selectStyle,
  minWidth: 120,
  flex: 1,
}

// columns — whitelist доступных полей поиска для конкретного эндпоинта (users/sessions/cams)
// labels — необязательная карта {column: человекочитаемое название} для этих же колонок
export default function SearchBar({ columns, labels, onSearch, appliedFilter, compact = false, children }) {
  const defaultColumn = compact && columns.includes('name') ? 'name' : columns[0]
  const [column, setColumn] = useState(appliedFilter?.search_column || defaultColumn)
  const [value, setValue] = useState(appliedFilter?.search || '')
  const [method, setMethod] = useState(appliedFilter?.search_method || 'include')

  function submit(e) {
    e.preventDefault()
    if (!value.trim()) {
      onSearch({ search: null, search_column: null })
      return
    }
    onSearch({ search: value.trim(), search_column: column, search_method: method })
  }

  function clear() {
    setValue('')
    onSearch({ search: null, search_column: null })
  }

  const filters = (
    <>
      <select aria-label="Поле поиска" value={column} onChange={(e) => setColumn(e.target.value)} style={selectStyle}>
        {columns.map((c) => (
          <option key={c} value={c} style={{ background: 'var(--bg)' }}>
            {labels?.[c] ?? c}
          </option>
        ))}
      </select>
      <select aria-label="Условие поиска" value={method} onChange={(e) => setMethod(e.target.value)} style={selectStyle}>
        <option value="include" style={{ background: 'var(--bg)' }}>
          содержит
        </option>
        <option value="equals" style={{ background: 'var(--bg)' }}>
          равно
        </option>
      </select>
    </>
  )

  const query = (
    <>
      <input
        aria-label={compact && column === 'name' ? 'Поиск по названию' : 'Текст поиска'}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={compact && column === 'name' ? 'Поиск по названию' : 'Поиск'}
        style={compact ? { ...inputStyle, minWidth: 0 } : inputStyle}
      />
      <Button small type="submit">Найти</Button>
      {(value || appliedFilter?.search) && <Button small onClick={clear} type="button">Сбросить</Button>}
    </>
  )

  return (
    <form role="search" onSubmit={submit} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: compact ? 12 : 16 }}>
      {compact ? <div className="device-search-query">{query}</div> : <>{filters}{query}</>}
      {compact && <details className="device-search-options">
        <summary>{children ? 'Фильтры и порядок' : 'Фильтры'}</summary>
        <div className="device-search-filters">{filters}{children}</div>
      </details>}
    </form>
  )
}
