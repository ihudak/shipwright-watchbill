# Signing in with Microsoft

Signing in by e-mail and password always works. Microsoft is an addition, which the admin sets up once
for the server. It takes about ten minutes, and needs a Microsoft Entra tenant in which you may
register an app.

## What Microsoft requires

The address of your server has to begin with `https://`. The one exception is `localhost`, as in
`http://localhost:8080`. See [install.md](install.md#on-the-internet-with-https) for https.

## One tenant, or personal accounts

Watchbill handles exactly one of these:

- **one tenant**: the accounts of one organization, guests in it included. You give its ID;
- **`consumers`**: personal Microsoft accounts, such as those of outlook.com.

Several tenants at once are not possible yet. `common`, `organizations` and a domain name such as
`example.com` do not work, and the server does not start with them.

## Steps

The callback address is your `PUBLIC_URL` followed by `/api/v1/oidc/microsoft/callback`, for example:

```
https://watch.example.com/api/v1/oidc/microsoft/callback
```

1. Open the [Microsoft Entra admin center](https://entra.microsoft.com/). Under **Entra ID**, open
   **App registrations**, and choose **New registration**.
2. Give a name, which people see when they sign in.
3. Under **Supported account types**, choose **Single tenant only** for one tenant, or **Personal
   accounts only** for `consumers`.
4. Choose **Register**.
5. The **Overview** of the app shows the **Application (client) ID**, which is `MICROSOFT_CLIENT_ID`,
   and the **Directory (tenant) ID**, which is `MICROSOFT_TENANT` for one tenant. You find the tenant's
   ID also under **Entra ID**, **Overview**, **Properties**, **Tenant ID**. For personal accounts, set
   `MICROSOFT_TENANT=consumers`.
6. Open **Authentication**. Choose **Add Redirect URI**, then **Web**, enter the callback address, and
   choose **Configure**.
7. Open **Certificates & secrets**, then **Client secrets**, and choose **New client secret**. Give a
   description and a time after which it ends, at most 24 months. Choose **Add**.
8. Copy the **Value**, not the Secret ID, at once: it is shown only now. It is
   `MICROSOFT_CLIENT_SECRET`. Note the day it ends: after that, signing in with Microsoft fails until
   you make a new one.
9. Write `MICROSOFT_CLIENT_ID=`, `MICROSOFT_CLIENT_SECRET=` and `MICROSOFT_TENANT=`, each with its
   value, into `.env` beside your compose file.
10. Start the server again:

```
docker compose up -d
```

The page to sign in now offers **Sign in with Microsoft**.

## Who can sign in with it

Only people of this server. Nobody gets in just because they are in your tenant.

- **A new person** joins by an invitation first. The admin makes the link under People; the person
  opens it and chooses **Join with Microsoft**. The invitation has to have the account's e-mail
  address, or, for a work account without one, its user name.
- **Somebody who is here already**, the admin too, signs in with their password, opens **Profile**, and
  chooses **Add** beside Microsoft.

## Where it does not work

Back on the pages of Watchbill, the page says why; for other failures see the log:

```
docker compose logs watchbill
```

The automatic tests of Watchbill use a stand-in for Microsoft. They do not try the real service. The
names of Microsoft's menus were those of Microsoft's documentation when this page was written.
