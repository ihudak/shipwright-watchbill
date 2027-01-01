import { type ReactNode, useState } from 'react'
import type { WallSession } from '../../server/wall.ts'

// Whose session it is.
export const Person = ({ s: { person, mine } }: { s: WallSession }) => {
  const name = mine ? 'You' : person.name
  return <Face name={name} picture={person.picture}><span className="cut">{name}</span></Face>
}

type FaceProps = { name: string; picture?: string | null; children?: ReactNode }

// The picture of a person, or the first letter of their name, and beside it what is given.
export function Face({ name, picture, children }: FaceProps) {
  const [broken, setBroken] = useState<string>() // the picture that did not load
  return (
    <span className="who">
      {picture && picture !== broken
        ? <img src={picture} alt="" referrerPolicy="no-referrer" onError={() => setBroken(picture)} />
        : <em aria-hidden="true">{Array.from(name)[0]?.toUpperCase()}</em>}
      {children}
    </span>
  )
}
