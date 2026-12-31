// Why signing in with Google or Microsoft did not work: the code the browser is sent back with, and
// the sentence the page shows for it. This file imports nothing, so that the web pages can.
export const OIDC_ERRORS = {
  off: 'Signing in this way is not set up on this server',
  unreachable: 'The provider could not be reached. Try again',
  state: 'This sign-in took too long, or did not start here. Try again',
  cancelled: 'The sign-in was cancelled',
  failed: 'The sign-in did not work. Try again',
  unknown: 'Nobody here has added this account. Sign in another way and add it in your profile, '
    + 'or ask for an invitation',
  email: 'This invitation is for another address', // the page knows the address, and names it
  google_unconfirmed: 'Google gave no confirmed address',
  microsoft_unconfirmed: 'Microsoft gave no confirmed address',
  name: 'The account gave no name. Set a password instead, or ask for an invitation with your name',
  gone: 'This link does not work any more. Ask for a new one',
  one_person: 'This server is for one person',
  reset: 'This link takes a new password',
  known: 'There is a person with this address already',
  taken: 'This account belongs to somebody here already',
  second: 'You have added another account of this provider already. Remove it first',
  signin: 'Sign in, and add the account from your profile',
  cross_site: 'Add the account from your profile',
  'slow-down': 'Too many tries. Wait a minute and try again',
} as const

export type OidcError = keyof typeof OIDC_ERRORS
