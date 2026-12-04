# A simulated server, in place of a rented one

**Why.** The project will not go live. It is a public showcase, so its claims have to be ones a
reader can rerun: that it can be deployed by its own guide, backed up, restored, rolled back and put
under load.

**Goals.** One command on a computer with Docker builds a server, deploys the project to it by
`docs/DEPLOY.md`, tests it from outside over `https`, and removes it again. The results go in the
README.

**Not goals.** A public address, a real bucket or real email. Saying anything about how fast a rented
server would be.

## Approaches

| Approach | For | Against |
|---|---|---|
| **A server in a container** (picked by the user) | Follows the whole guide, server setup included, with only Docker | Needs a privileged container; swap and a provider's firewall cannot be simulated |
| A virtual machine | Closest to a real server | A new tool and a large download; not Docker |
| Only the application's containers, with limits | Least work | The server setup in the guide stays untested |

## Design

- Three throwaway containers in a Compose project of their own, `booking-sim`: the **server**
  (Ubuntu 24.04 with systemd, SSH and cron, held to 2 cores and 4 GB, running its own Docker), a
  **registry** it pulls releases from, and a **store** standing in for the backup bucket.
- The computer plays the user: it reaches the server by SSH and over `https`, holds the private backup
  key, and generates the load.
- The commands run on the server are taken from the code blocks of `docs/DEPLOY.md`. What has to
  differ is a written list of replacements; a replacement that no longer matches anything fails the
  run, so the guide and the simulation cannot drift apart unnoticed.
- `https` uses a certificate from Caddy's own authority for `localhost`, so the secure cookies are
  exercised.

## What differs from a real server

No swap file (a memory limit stands in), no provider firewall, no DNS, a private certificate, a
registry and a store reached over plain `http`, the repository cloned from a local copy, images built
for this computer's processor, and processor cores that are faster than a rented server's.

## Left to the builder

File names inside `ops/sim/`, and how the checks are printed.
