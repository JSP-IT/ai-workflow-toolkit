# Single sign-on

People can sign in with the accounts of a sign-in service that speaks OpenID Connect, such as Keycloak. It is off by default:
without `OIDC_ISSUER` the application has its own people and passwords. API keys work in the same way in both cases.

Tested with Keycloak 26. Another service works if it puts the roles into the same claim.

## Settings of the application

In `.env`:

```bash
PUBLIC_URL=https://workflows.example.com
OIDC_ISSUER=https://auth.example.com/realms/example
OIDC_CLIENT_ID=ai-workflow-toolkit
OIDC_CLIENT_SECRET=
```

| Setting | Default | |
| --- | --- | --- |
| `PUBLIC_URL` | – | The address where people open this application, without a path. With `https://` the cookies are only for HTTPS |
| `OIDC_ISSUER` | – | The address of the service. Turns single sign-on on, and then the two below and `PUBLIC_URL` are needed too |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | – | What this application is called in the service, and its secret. `OIDC_CLIENT_SECRET_FILE` names a file with the secret |
| `OIDC_PROVIDER_NAME` | – | What the sign-in button calls the service |
| `OIDC_ORGANIZATION` | – | The organisation that the roles are for. Needed when there are several |
| `AUTH_LOCAL_LOGIN` | `true` | `false`: no passwords at all. Has no effect without `OIDC_ISSUER` |
| `OIDC_ALLOW_HTTP` | `false` | `true` accepts an issuer with `http://`. Without it only for `localhost` and `*.localhost` |

The browser and the server must both reach the service at the address of `OIDC_ISSUER`. It may be in a private network: the
`OUTBOUND_` settings are for the connections of workflows and do not concern it. The application starts also when the service
does not answer yet.

## Settings of Keycloak

1. **Clients**, **Create client**: type *OpenID Connect*, client ID `ai-workflow-toolkit`. Turn *Client authentication* on and
   leave only *Standard flow*.
2. The addresses, with your own `PUBLIC_URL`:
   - *Valid redirect URIs*: `https://workflows.example.com/auth/oidc/callback`
   - *Valid post logout redirect URIs*: `https://workflows.example.com/`
3. **Credentials**: copy the client secret to `OIDC_CLIENT_SECRET`.
4. **Advanced**: *Proof Key for Code Exchange Code Challenge Method* `S256`.
5. **Settings**, *Logout settings*: *Front channel logout* off, *Backchannel logout URL*
   `https://workflows.example.com/auth/oidc/backchannel-logout`, *Backchannel logout session required* on. The address can also
   be one inside your network, such as `http://app:8530/auth/oidc/backchannel-logout`.
6. **Roles**: make `viewer`, `auditor`, `operator`, `editor` and `admin`. See [who may do what](administration.md#people-and-roles).
7. **Client scopes**, *ai-workflow-toolkit-dedicated*, **Add mapper**, **By configuration**, *User Client Role*: client ID
   `ai-workflow-toolkit`, token claim name `resource_access.ai-workflow-toolkit.roles`, *Multivalued* on and **Add to ID token
   on**. Without this nobody has access, because Keycloak puts the roles only into the access token by default.
8. Give the roles to people, or to groups whose members get them.

## How it works

- **Role:** the claim `resource_access.<client id>.roles` of the ID token. Capital letters do not matter. Of several roles the
  last one in the order viewer, auditor, operator, editor, admin counts, and unknown names are ignored. Someone without a role is
  not let in.
- **Organisation:** the roles are for one organisation, the only one or the one that `OIDC_ORGANIZATION` names. When it does
  not exist, the first person who signs in with the role `admin` makes it, without the setup in the browser. It can be renamed
  later. Memberships of other organisations stay as they are.
- **People:** the first sign-in makes an account. If the email address belongs to an account here, that account is used, but
  only when the service has verified the address. The name and the role are updated at every sign-in, so a role that is changed
  here lasts only until the next one, and a role that is changed in the service takes effect at the next one.
- **Passwords end when an account is linked.** An administrator of any organisation can make an account and choose its
  password, so whoever made it could still get in. When an account is linked to a person of the service, its password is therefore removed
  and its earlier sessions end, with a line in the audit log. API keys belong to the organisation and stay.
- **Email address:** a new address is taken into use only when the service has verified it. Until then the person gets in and the
  account keeps its earlier address, so nobody can take the address of somebody else and wait.
- **Links:** `/auth/oidc/login?next=/runs` leads through the sign-in to a page of this application. `lang=fi` or `lang=en` in it
  sets the person's language. The sign-in page of the service opens in the language of this application.
- **Signing out** ends the session here and in the service. When a session ends in the service, it tells this application, and
  pages that are open go back to the sign-in. Closing somebody's account in the service does not alone end a session that is
  open here: end the person's sessions there too.
- **Only single sign-on** (`AUTH_LOCAL_LOGIN=false`): the sign-in page leads straight to the service, and people are not added
  here. Try first that someone gets in with the role `admin`.
- **Making organisations** stays with platform administrators, that is, with the person who made the installation in the browser.
  The service does not give this right. `OIDC_ORGANIZATION` has to be set before a second organisation can be made.

## When the service is lost

Whoever can run commands on the server gets in without it:

1. Give an administrator's account a password:
   `docker compose exec app node server/src/reset-password.ts name@example.com`
2. If `AUTH_LOCAL_LOGIN` is `false`, set it to `true` in `.env` and run `docker compose up -d`.
3. Sign in with the email address and the password.

The password works until the account is linked to a new identity of a service. Remove `OIDC_ISSUER` and the other `OIDC_`
settings if the service does not come back.
