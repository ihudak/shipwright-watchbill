# Signing in with Google

Signing in by e-mail and password always works. Google is an addition, which the admin sets up once for
the server. It takes about ten minutes.

## What Google requires

Google accepts the address of your server only if:

- it begins with `https://`. The one exception is `localhost`, as in `http://localhost:8080`;
- it is a name and not a bare IP address such as `192.168.1.20`;
- the name ends like a public one, such as `.com` or `.de`. Names such as `homeserver` or
  `homeserver.local` are refused.

So a server that is reached over plain http at home can use passwords only. See
[install.md](install.md#on-the-internet-with-https) for https.

## Steps

The callback address is your `PUBLIC_URL` followed by `/api/v1/oidc/google/callback`, for example:

```
https://watch.example.com/api/v1/oidc/google/callback
```

1. Open the [Google Cloud console](https://console.cloud.google.com/). Make a project, or pick one.
2. In the menu, open **Google Auth platform**, then **Branding**. Where it says that it is not
   configured yet, choose **Get started**. Give an app name and a support e-mail address.
3. Under **Audience**, choose **External**. Choose **Internal** where only the people of your own
   Google Workspace organization shall sign in. Give a contact address, agree to the policy, and
   create.
4. With **External**, the page **Audience** shows the publishing status **Testing**. Watchbill asks
   only for the name, the e-mail address and the picture. **Publish app** lets everybody sign in. If you
   stay in testing and somebody is refused, add them under **Test users**.
5. Open **Clients**, and choose **Create client**. As application type, choose **Web application**, and
   give it a name.
6. Under **Authorized redirect URIs**, add the callback address, exactly as above: the same scheme,
   name and port, and no slash at the end.
7. Choose **Create**. Copy the **Client ID** and the **Client secret** at once: Google shows the secret
   in full only this once.
8. Write both into `.env` beside your compose file, as `GOOGLE_CLIENT_ID=` and the client ID, and
   `GOOGLE_CLIENT_SECRET=` and the secret.
9. Start the server again:

```
docker compose up -d
```

The page to sign in now offers **Sign in with Google**.

## Who can sign in with it

Only people of this server. Nobody gets in just because they have a Google account.

- **A new person** joins by an invitation first. The admin makes the link under People; the person
  opens it and chooses **Join with Google**. The account has to have the address of the invitation.
- **Somebody who is here already**, the admin too, signs in with their password, opens **Profile**, and
  chooses **Add** beside Google.

## Where it does not work

- `redirect_uri_mismatch` on Google's page: the redirect URI in the console is not exactly the callback
  address, or `PUBLIC_URL` is not what you think.
- Back on the pages of Watchbill: the page says why; for other failures see the log,
  `docker compose logs watchbill`.

The automatic tests of Watchbill use a stand-in for Google. They do not try the real service. The names
of Google's menus were those of Google's documentation when this page was written.
