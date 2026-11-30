---
id: K8STDR
---

# Tamanu deployment rollout

The requirements in this spec apply to every [deployment](../../overview.md#tamanu-deployment): the objects the [renderer](../../overview.md#renderer) produces for it, and the Application that the [stub](../../overview.md#stub) creates to apply them.
In this spec, `<server>` is `central` or `facility-N`, where N numbers the facilities of a deployment from 1.

## Borrowed terms

| term | meaning |
|---|---|
| Application | An Argo CD `Application`, the declaration of one deployment that Argo CD keeps in sync ([Argo CD declarative setup](https://argo-cd.readthedocs.io/en/stable/operator-manual/declarative-setup/)). |
| sync hook | A resource that Argo CD runs during a sync instead of keeping applied. A hook that is deleted before it is created again runs afresh on every sync ([Argo CD resource hooks](https://argo-cd.readthedocs.io/en/stable/user-guide/resource_hooks/)). |
| Synced, Healthy | The sync status and the health status that Argo CD reports for an Application ([Argo CD resource health](https://argo-cd.readthedocs.io/en/stable/operator-manual/health/)). |
| Deployment | The Kubernetes workload resource. The capitalised word never means a deployment of Tamanu ([Kubernetes Deployments](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/)). |
| node affinity | A required or preferred match of a pod against node labels ([Kubernetes assigning pods to nodes](https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/)). |
| topology spread constraint | A limit on how unevenly the pods of a workload sit across nodes ([Kubernetes pod topology spread constraints](https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/)). |
| PodDisruptionBudget | A limit on how many pods of a workload may be voluntarily disrupted at once ([Kubernetes disruptions](https://kubernetes.io/docs/concepts/workloads/pods/disruptions/)). |
| database cluster | A CloudNativePG `Cluster`, a PostgreSQL primary with its replicas ([CloudNativePG documentation](https://cloudnative-pg.io/documentation/current/)). |

## Application

A Tamanu deployment is the central server, facility servers and patient portal of one namespace, with their databases, applied by one Argo CD Application.
The stub is the per-deployment program that creates what the renderer cannot render, and the Application that applies the render.

The stub MUST create one Application for each deployment.

The Application MUST be named as the namespace of the deployment, and MUST belong to the `tamanu` project.

The Application MUST apply the render of the deployment to that namespace.

The Application MUST use [automated sync, with prune and self-heal](https://argo-cd.readthedocs.io/en/stable/user-guide/auto_sync/).

The Application MUST use server-side apply and server-side diff.

The Application SHOULD retry a failed sync a bounded number of times, with a delay that grows after each failure.

Deleting the Application MUST delete every resource it created.

Where a deployment restores its central database from a snapshot that [pgsnap](../pgsnap.md) produced in `tamanu-seed`, the stub MUST create in the namespace of the deployment a VolumeSnapshot backed by the same underlying storage snapshot before the Application is created.

Deleting that VolumeSnapshot MUST leave the underlying storage snapshot in place.

Which renderer renders an Application is specified in [K8STRO](renderer-rollout.md).

## Sync order

The renderer MUST order the [sync waves](https://argo-cd.readthedocs.io/en/stable/user-guide/sync-waves/) of the resources of a deployment as the following table gives, earliest first.

| order | resources |
|---|---|
| 1 | The rendered configuration ConfigMaps, the application service account, the quiesce service account with its Role and RoleBinding, the claim of each [shared filesystem](../../overview.md#shared-filesystem) volume, and the database clusters with their backup resources. |
| 2 | The `<server>-quiesce` Jobs. |
| 3 | The `<server>-reporting-grants` and `<server>-migrator` Jobs. |
| 4 | The `central-provisioner` Job, the `facility-N-setup-sync` Jobs and the `<server>-resume` Jobs. |
| 5 | Deployments, Services, Gateways with their traffic policies, HTTPRoutes, PodDisruptionBudgets, the `central-db-tailscale` Service, the seed top-up Job, the synthetic tests Deployment, and the `wake` CronJob. |

A route MUST NOT be applied before the Service it names.

## Database health

The Argo CD of each cluster that hosts deployments MUST report a database cluster as Healthy once its Ready condition is true.

That Argo CD MUST report a database cluster as Healthy while the cluster carries the annotation `cnpg.io/hibernation=on`.

That Argo CD MUST give the health of a hibernated database cluster the message `Hibernated`.

That Argo CD MUST report any other database cluster as Progressing.

## Hook Jobs

The `<server>-reporting-grants`, `<server>-quiesce`, `<server>-migrator`, `<server>-resume`, `central-provisioner` and `facility-N-setup-sync` Jobs MUST be sync hooks that Argo CD deletes before it creates them again.

A sync MUST run each of those Jobs, including a sync that changes nothing in the Tamanu image.

## Quiescing for migrations

The processes of a server are the Deployments the renderer defines for that server, other than its web frontend.

Before the `<server>-migrator` Job runs, the `<server>-quiesce` Job MUST determine, by running the Tamanu image against the database of the server, whether migrations are pending on that database.

The `<server>-quiesce` Job MUST fail when the Tamanu image reports an error instead of an answer.

The `<server>-quiesce` Job MUST treat migrations as pending when it cannot determine otherwise.

When migrations are pending, the `<server>-quiesce` Job MUST scale every process of the server to zero replicas, and MUST finish only once no pod of those processes remains.

When no migrations are pending, the `<server>-quiesce` Job MUST leave the processes of the server as they are.

Before scaling a process to zero, the `<server>-quiesce` Job MUST record the replica count of the process in the annotation `tamanu.bes.au/replicas-before-migration` on its Deployment, unless the Deployment already carries the annotation.

The `<server>-resume` Job MUST scale every process of the server that carries the annotation to the replica count it records, and MUST then remove the annotation.

The `<server>-resume` Job MUST leave a process without the annotation as it is.

> [!NOTE]
> A failed migration fails the sync before the `<server>-resume` Job runs, so the processes stay stopped against a partly migrated database until a later sync migrates successfully.
> The annotation outlives a failed sync, so a retried `<server>-quiesce` Job keeps the replica count recorded before the first attempt rather than zero.

The `<server>-quiesce` and `<server>-resume` Jobs MUST run as the service account `tamanu-quiesce`.

That service account MUST hold permissions only on Deployments, their scale and pods, and only in the namespace of the deployment.

## Version-gated steps

The renderer MUST treat a behaviour in the following table as present from the first Tamanu release given for it, and as absent before.

| behaviour | first release | before it |
|---|---|---|
| The `facility-N-setup-sync` Job seeds the central address and credentials of a facility. | 2.60.0 | The facility configuration carries the sync setup itself, and the Job is omitted. |
| A facility has FHIR workers. | 2.60.0 | A facility has no FHIR workers. |
| Tamanu creates and manages its own `tamanu_raw` and `tamanu_reporting` database roles. | 2.60.0 | The `raw` and `reporting` roles, their password Secrets and the variables that read them are kept. |
| Tamanu reads its token signing secrets and its time zone from the environment before its configuration. | 2.62.0 | The rendered configuration of each server also carries the signing secret and time zone keys, mapped from the same environment variables. |
| The seed top-up Job exists. | 2.65.0 | The Job is omitted. |
| The Tamanu image reports whether migrations are pending, and the `<server>-quiesce` and `<server>-resume` Jobs and the quiesce service account exist. | 2.67.0 | The Jobs and the service account are omitted, and the processes of each server keep running while its migrator runs. |

A pre-release of a first release MUST count as that release.

A deployment whose Tamanu version is unknown MUST be treated as lower than every first release.

The Tamanu version of a deployment MUST be the version the stub read from the image, and MUST NOT be inferred from the image tag.

> [!NOTE]
> The first releases are facts of Tamanu that the renderer encodes: the release that first ships a command or takes over a behaviour.
> A step whose command the image lacks exits with an error and fails the sync, so an unknown version errs towards the older behaviour.

## Seed top-up

A deployment MUST have a seed top-up Job only when it is configured to be topped up with generated data, by the parameter `seedSnapshot` being true.

The seed top-up Job MUST run once for each image and each change to its pod spec.

The name of the seed top-up Job MUST be derived from the image tag and its pod spec, so that a render that changes the pod creates a new Job rather than altering the old one, and MUST begin with `central-seed-top-up-`.

The seed top-up Job MUST NOT be a sync hook and MUST NOT have a time to live after it finishes.

A sync of an unchanged image MUST leave the Job as it is.

A sync of a new image MUST create the Job for that image and prune the Job of the previous image.

> [!NOTE]
> Each run adds more generated records.
> A Job that runs on every sync, or that is recreated after it is cleaned up, grows the data on each sync.

The renderer MUST refuse a deployment that is configured to be topped up with generated data when the parameter `nodeEnv` of the deployment is `production`.

## Update strategy

The central task runner, the task runner of each facility and the sync server of each facility MUST be updated by [recreation](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/).

> [!NOTE]
> Each of these runs scheduled work or sync, which two instances at once would run twice.

An API server, a web frontend and a FHIR worker MUST be updated by rolling update.

## Server health

An API server, a facility sync server and a web frontend MUST declare a [startup probe and a liveness probe](https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/), each of which fetches the root path of the server.

The startup probe of an API server and of a facility sync server MUST allow the server at least five minutes to start.

The liveness probe of an API server and of a facility sync server MUST allow each check five seconds to answer and MUST tolerate six failed checks in a row before the server is restarted.

> [!NOTE]
> A sync page can occupy these servers for seconds at a time, and a probe that is stricter than that restarts a server in the middle of the sync it is serving, which then starts again from the beginning.
> A rollout starts many pods at once on busy nodes, so a server can need far longer than usual to start, and a server killed for it starts again from nothing.

## Replicas

The renderer MUST take the replica count of a workload from the setting for that workload on the central server or on facility servers where one is given, else from the setting for that workload on every server, else from the default.

The renderer MUST raise a count below its minimum to the minimum, and MUST lower a count above its maximum to the maximum.

The renderer MUST NOT refuse a count for being outside its range.

| workload | default | minimum | maximum |
|---|---|---|---|
| API server of the central server and of each facility | 2 | 0 | 5 |
| database cluster instances | 2 | 2 | 3 |
| task runner and FHIR workers | 1 | 0 | 1 |
| web frontend of the central server and of each facility | 2 | 0 | 5 |
| patient portal web frontend | 2 | none | none |

The sync server of each facility MUST have exactly one replica.

A facility whose task replica count is zero MUST have no task runner and no FHIR worker.

The central server of a deployment whose task replica count is zero MUST keep its task runner and its FHIR workers at zero replicas.

The synthetic tests Deployment MUST have exactly one replica.

How a sync treats the replica count of a live Deployment is specified under [ignored differences](#ignored-differences).

## Synthetic tests

The synthetic tests Deployment MUST rest at least thirty minutes between rounds of tests.

> [!NOTE]
> A round creates hundreds of records on every server, so a shorter rest buries the data that people testing the deployment by hand are working with.

## Placement

A deployment has the settings in the following table, each given by the parameter named.

| setting | parameter | values | default |
|---|---|---|---|
| capacity | `capacity` | `spot`, `ondemand` | `spot` |
| architecture | `architecture` | `arm64`, `amd64` | `arm64` |

The renderer MUST refuse a deployment whose capacity or architecture is not one of the listed values, with a message that names the value.

Every pod that the renderer defines for a server, a web frontend, the patient portal or the synthetic tests, including the pods of Jobs, MUST require a node with the label `bes.node.purpose=workload` and the label `bes.node.arch` equal to the architecture of the deployment.

A deployment with capacity `ondemand` MUST run those pods only on nodes with the label `bes.node.schedule=ondemand`.

A deployment with capacity `spot` SHOULD run those pods on nodes with the label `bes.node.schedule=spot`.

A deployment with capacity `spot` SHOULD give those pods a [toleration](https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/) of the taint `spotInstance=true:PreferNoSchedule`.

The database clusters of a deployment MUST follow the capacity of the deployment.

A database cluster of a deployment on capacity `spot` MUST be placed as a [K8SPGC](../postgres.md#scheduling-and-disruption) cluster that opts into neither the critical database pool nor on-demand placement.

A database cluster of a deployment on capacity `ondemand` MUST be placed as a [K8SPGC](../postgres.md#scheduling-and-disruption) cluster that opts into on-demand placement.

The instances of a database cluster SHOULD run on nodes with the label `bes.node.arch=arm64`, whatever the architecture of the deployment.

The instances of a database cluster SHOULD all run in one availability zone.

A deployment MAY opt out of the single availability zone.

The replicated servers are those in the following table.

| replicated server | Service |
|---|---|
| central API | `central-api` |
| central web frontend | `central-web` |
| API of facility N | `facility-N-api` |
| web frontend of facility N | `facility-N-web` |
| patient portal web frontend | `patient-portal-web` |

The pods of each replicated server MUST be spread across nodes, so that no node hosts more than one pod more than any other node.

A pod that would break that spread MUST stay unscheduled.

The spread MUST be counted over the pods of the current rollout of the workload only.

> [!NOTE]
> A count over every rollout of the workload lets a rolling update surge onto nodes that already host a replica.

Each replicated server MUST have a PodDisruptionBudget that allows one pod to be unavailable.

The PodDisruptionBudget of a replicated server MUST bear the name of its Service.

The database clusters of a deployment MUST NOT keep the disruption budgets of the database operator unless the deployment asks to keep them.

## Ignored differences

The Application MUST [ignore the differences](https://argo-cd.readthedocs.io/en/stable/user-guide/diffing/) in the following table, and MUST [respect them](https://argo-cd.readthedocs.io/en/stable/user-guide/sync-options/#respect-ignore-difference-configs) when it syncs.

| resource | ignored field | changed by |
|---|---|---|
| Deployment | the replica count | the downscaler, the `<server>-quiesce` and `<server>-resume` Jobs, and anyone who scales by hand |
| Deployment | the annotation `tamanu.bes.au/replicas-before-migration` | the `<server>-quiesce` and `<server>-resume` Jobs |
| Deployment | the annotations `downscaler/force-downtime` and `downscaler/original-replicas` | hibernation and the downscaler |
| database cluster | the annotation `cnpg.io/hibernation` | hibernation and waking |
| ConfigMap `provisioning`, `config-central` and `config-facility-N` | `data` and `binaryData` | anyone who edits the configuration by hand |

Scaledown is specified in [K8STSD](scaledown.md).

## Update completion

The stub MUST NOT complete an update of a deployment until the Application of the deployment is Synced and Healthy.

The stub MUST take the Application to be Synced and Healthy only once Argo CD has compared it against the spec the update applied.

> [!NOTE]
> Argo CD records the spec it last compared in `status.sync.comparedTo`.
> Until that matches the spec, the status shown is the previous spec's, and a deployment that was Healthy before the update would otherwise complete it at once.

The stub MUST fail an update when a sync operation of the Application finishes failed or in error after the update began.

The stub MUST NOT fail an update for a sync operation that finished before the update began.

The stub MUST fail an update when the Application is not Synced and Healthy within the wait limit.

The wait limit SHOULD default to 30 minutes.

The wait limit MAY be set for each deployment.
