import { useState } from 'react'
import type { WallSession } from '../../server/wall.ts'

// Whose session it is: the picture or the first letter, and the name.
export function Person({ s: { person, mine } }: { s: WallSession }) {
  const [broken, setBroken] = useState<string>() // the picture that did not load
  const name = mine ? 'You' : person.name
  return (
    <span className="who">
      {person.picture && person.picture !== broken
        ? <img src={person.picture} alt="" referrerPolicy="no-referrer" onError={() => setBroken(person.picture)} />
        : <em aria-hidden="true">{Array.from(name)[0]?.toUpperCase()}</em>}
      <span className="cut">{name}</span>
    </span>
  )
}
