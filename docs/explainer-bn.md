Chinta koro na, eta shuru te shobar e confusing lage. Ami ekta analogy diye bujhai, tarpor step by step flow dekhai.

## Analogy: Ekta restaurant

- **GitHub** = customer, jey order dey (PR open kore)
- **Tomar Hono server** = waiter, order nie kitchen e dey, nijer kichu rannna kore na
- **Queue (Redis)** = order slip rakhar jaygay
- **Worker** = chef, jey asol kaj kore (review likhe)
- **LLM** = chef er expert recipe book
- **Database** = khata, jekhane shob record thake
- **Indexer** = librarian, jey puro codebase er ekta searchable index banay rakhe

## Boro chhobi

```
Developer PR open kore
        |
        v
     GitHub  ---(webhook: "PR khulse!")--->  Tomar Hono Server
                                                   |
                                      signature check, tarpor job queue te rakhe
                                                   |
                                                   v
                                             Queue (Redis)
                                                   |
                                                   v
                                               Worker
                                 1. GitHub theke diff ane
                                 2. Indexer theke related code ane
                                 3. LLM ke bole "review koro"
                                 4. Result validate kore
                                                   |
                                                   v
                                  GitHub API diye PR e comment post kore
                                                   |
                                                   v
                                    Developer PR te review dekhe
```

## Step by step, ekta example diye

Dhoro Rahul ekta PR open korlo.

**Step 1: GitHub tomake khobor dey.**
GitHub tomar server ke ekta message pathay (eta ke bole **webhook**): "Rahul PR #12 khulse, repo: shop-app".

**Step 2: Hono server receive kore.**
Server check kore message ta sotti GitHub theke esheche kina (**signature verify**). Tarpor ekta job queue te rakhe diye sathe sathe "ok" bole dey. Keno? Karon review banate somoy lage, ar GitHub onek dheri hole timeout kore.

**Step 3: Worker job ta tole.**
Queue theke job niye kaj shuru kore.

**Step 4: Diff ane.**
GitHub API theke jane PR e kon kon file e ki ki change hoyeche. Lockfile, generated code, binary skip kore.

**Step 5: Context ane (indexing er kaj).**
Shudhu diff dekhe valo review hoy na. Dhoro Rahul `calculatePrice()` function change korlo. Kintu oi function onno 5ta file theke call hoy. Tai worker **index** theke oi related file gulo khuje ane. Eta e **RAG**, jeta tumi already shikhcho.

**Step 6: LLM ke dey.**
Prompt e thake: diff + related code + repo er rules. LLM bole "line 42 e null check nei, crash korte pare."

**Step 7: Validate ar filter.**
LLM er JSON answer zod diye check kore. Faltu ba style-only comment felé dey. Shudhu kaj er comment rakhe.

**Step 8: PR e comment post kore.**
GitHub API diye inline comment dey, specific line e. Rahul PR page e dekhe.

**Step 9: Database e save kore.**
Review, findings, kon repo, koto token lagse, shob khata e likhe rakhe.

## Indexer alada kaj kore

Eta review er somoy na, **age thekei** chole.

```
App install hoy / code push hoy
        |
        v
   Indexer job
   1. Repo er file gulo ane
   2. Function/class onujayi chhoto tukra kore (chunking)
   3. Protita tukra ke vector e convert kore (embedding)
   4. Database e rakhe (pgvector)
```

Tahole review er somoy worker shudhu **khuje ane**, notun kore shob padhte hoy na. Tomar Transformer er embedding er motoi idea: related code kache kache thake.

## Dashboard alada

Ekta Next.js website, jekhane user GitHub diye login kore nijer repo er review, settings, usage dekhe. Eta bot er kajer upor nirbhor kore na. Bot dashboard charao chole.

## Mot koyta part

| Part | Kaj |
|---|---|
| Hono server | Webhook receive, verify, queue te dey |
| Queue + Worker | Pichone review banay |
| Indexer | Codebase er searchable copy rakhe |
| LLM | Review likhe |
| Database | Shob record |
| Dashboard | User er dekhar jonno UI |

## Beginner er jonno shobcheye boro kotha

**Shob ekshathe banate hobe na.** Prothome shudhu eta:

```
GitHub --> Hono server --> LLM --> PR e comment
```

Queue, indexer, database, dashboard shob pore ekta ekta kore jog korbe. Tai amra Milestone 1 theke shuru korchi: shudhu "PR khulle terminal e log ashe".

Ekhon bolo, kon part ta ekhono confusing lagche? Webhook, queue, naki indexing? Ami oi part ta aro chhoto kore example diye bujhiye dibo.