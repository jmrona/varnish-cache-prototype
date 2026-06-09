# Local Kubernetes Varnish Example

This folder shows how the Docker Compose prototype maps to Kubernetes.

The goal is educational:

- Kubernetes runs the containers as Pods.
- Deployments keep Pods running.
- Services provide stable DNS names like `origin` and `content-api`.
- A ConfigMap provides Varnish's `default.vcl`.
- `kubectl port-forward` exposes Varnish locally for testing.

This is not a production Kubernetes setup. It intentionally avoids Helm, ingress controllers, TLS, registries, autoscaling, and Varnish Enterprise.

## Files

```text
k8s/
  Dockerfile.origin
  Dockerfile.content-api
  README.md
  manifests/
    namespace.yaml
    content-api.yaml
    origin.yaml
    varnish-configmap.yaml
    varnish.yaml
    kustomization.yaml
```

## Prerequisites

Install and run:

- Docker
- `kind`
- `kubectl`

Check them:

```sh
docker --version
kind --version
kubectl version --client
```

## 1. Create A Local Kubernetes Cluster

```sh
kind create cluster --name varnish-prototype
```

If the cluster already exists:

```sh
kind get clusters
```

## 2. Build Local Images

Run these from the project root, not from `k8s/`:

```sh
docker build -t varnish-k8s-origin:local -f k8s/Dockerfile.origin .
docker build -t varnish-k8s-content-api:local -f k8s/Dockerfile.content-api .
```

The build context is `.` because the Dockerfiles copy source from `origin/` and `content-api/`.

## 3. Load Images Into kind

Kubernetes inside kind cannot automatically see your local Docker images. Load them into the cluster:

```sh
kind load docker-image varnish-k8s-origin:local --name varnish-prototype
kind load docker-image varnish-k8s-content-api:local --name varnish-prototype
```

Varnish uses the public `varnish:7.5` image directly.

## 4. Apply Kubernetes Manifests

```sh
kubectl apply -k k8s/manifests
```

This creates:

- Namespace: `varnish-prototype`
- Deployment and Service: `content-api`
- Deployment and Service: `origin`
- ConfigMap: `varnish-vcl`
- Deployment and Service: `varnish`

## 5. Wait For Pods

```sh
kubectl -n varnish-prototype get pods
```

Wait until all Pods are `Running` and ready:

```text
content-api-...   1/1   Running
origin-...        1/1   Running
varnish-...       1/1   Running
```

You can also wait with:

```sh
kubectl -n varnish-prototype wait --for=condition=available deployment/content-api --timeout=120s
kubectl -n varnish-prototype wait --for=condition=available deployment/origin --timeout=120s
kubectl -n varnish-prototype wait --for=condition=available deployment/varnish --timeout=120s
```

## 6. Expose Varnish Locally

```sh
kubectl -n varnish-prototype port-forward svc/varnish 6081:6081
```

Keep this command running. Use another terminal for curl tests.

If local port `6081` is already taken, forward a different local port:

```sh
kubectl -n varnish-prototype port-forward svc/varnish 16081:6081
```

Then use `http://localhost:16081` in the curl commands.

## 7. Test MISS Then HIT

```sh
curl -i http://localhost:6081/articles/welcome
curl -i http://localhost:6081/articles/welcome
```

Expected:

```text
First response:  X-Cache: MISS
Second response: X-Cache: HIT
```

## 8. Test Cache Key Variation

Brand:

```sh
curl -i -H 'X-Brand: alpha' http://localhost:6081/articles/welcome
curl -i -H 'X-Brand: alpha' http://localhost:6081/articles/welcome
curl -i -H 'X-Brand: beta' http://localhost:6081/articles/welcome
```

Expected:

```text
alpha first request:  MISS
alpha second request: HIT
beta request:         MISS
```

Locale:

```sh
curl -i -H 'X-Locale: fr-FR' http://localhost:6081/articles/welcome
curl -i -H 'X-Locale: fr-FR' http://localhost:6081/articles/welcome
curl -i -H 'Accept-Language: es-ES,es;q=0.9' http://localhost:6081/articles/welcome
```

Segment:

```sh
curl -i -H 'X-Segment: premium' http://localhost:6081/articles/welcome
curl -i -H 'X-Segment: premium' http://localhost:6081/articles/welcome
```

Inspect `X-Cache-Key-Debug`, `X-Brand`, `X-Locale`, and `X-Segment`.

## 9. Test Bypass Rules

Authorization bypass:

```sh
curl -i -H 'Authorization: Bearer test-token' http://localhost:6081/articles/welcome
```

Expected:

```text
X-Cache: PASS
```

Session cookie bypass:

```sh
curl -i -H 'Cookie: session=abc123' http://localhost:6081/articles/welcome
```

Expected:

```text
X-Cache: PASS
```

## 10. Test Fragment Caching

Suggested articles:

```sh
curl -i 'http://localhost:6081/fragments/suggested-articles?slug=welcome'
curl -i 'http://localhost:6081/fragments/suggested-articles?slug=welcome'
```

Expected:

```text
MISS then HIT
X-Cache-TTL: 120s
```

Ad fragment:

```sh
curl -i 'http://localhost:6081/fragments/ad?placement=sidebar'
curl -i 'http://localhost:6081/fragments/ad?placement=sidebar'
```

Expected:

```text
MISS then HIT
X-Cache-TTL: 30s
```

Account fragment:

```sh
curl -i http://localhost:6081/fragments/account
curl -i http://localhost:6081/fragments/account
```

Expected:

```text
Both responses: X-Cache: PASS
Cache-Control:  no-store, private
```

## 11. Inspect Kubernetes Objects

```sh
kubectl -n varnish-prototype get all
kubectl -n varnish-prototype get configmap varnish-vcl
kubectl -n varnish-prototype describe svc varnish
```

Logs:

```sh
kubectl -n varnish-prototype logs deployment/varnish
kubectl -n varnish-prototype logs deployment/origin
kubectl -n varnish-prototype logs deployment/content-api
```

## 12. Clear Varnish Cache

Restart the Varnish Deployment:

```sh
kubectl -n varnish-prototype rollout restart deployment/varnish
kubectl -n varnish-prototype rollout status deployment/varnish
```

The next cacheable request should be a `MISS` again.

## 13. Updating VCL

The Kubernetes example duplicates `varnish/default.vcl` inside `k8s/manifests/varnish-configmap.yaml`.

If either file changes, compare them intentionally so the examples do not drift by accident.

After changing `varnish-configmap.yaml`, apply and restart Varnish:

```sh
kubectl apply -k k8s/manifests
kubectl -n varnish-prototype rollout restart deployment/varnish
kubectl -n varnish-prototype rollout status deployment/varnish
```

ConfigMap changes do not automatically reload Varnish in this simple example.

## 14. Troubleshooting

If a Pod is not ready:

```sh
kubectl -n varnish-prototype get pods
kubectl -n varnish-prototype describe pod <pod-name>
kubectl -n varnish-prototype logs <pod-name>
```

If origin or content-api show `ImagePullBackOff`, you probably skipped image loading:

```sh
kind load docker-image varnish-k8s-origin:local --name varnish-prototype
kind load docker-image varnish-k8s-content-api:local --name varnish-prototype
kubectl -n varnish-prototype rollout restart deployment/origin deployment/content-api
```

If `kubectl port-forward` says the local port is busy:

```sh
kubectl -n varnish-prototype port-forward svc/varnish 16081:6081
curl -i http://localhost:16081/articles/welcome
```

If Varnish cannot reach origin, check Kubernetes Service DNS and endpoints:

```sh
kubectl -n varnish-prototype get svc origin content-api
kubectl -n varnish-prototype get endpoints origin content-api
```

## 15. Cleanup

Remove only the prototype namespace:

```sh
kubectl delete namespace varnish-prototype
```

Or delete the whole kind cluster:

```sh
kind delete cluster --name varnish-prototype
```

## What This Teaches

Kubernetes role:

```text
Run containers
Restart failed Pods
Provide Service DNS
Mount VCL config through ConfigMap
Expose Varnish locally through port-forward
Show logs and status through kubectl
```

Varnish role:

```text
Decide HIT/MISS/PASS
Build cache keys
Set TTL and grace
Bypass private traffic
Strip internal headers
Serve stale content during grace
```

Kubernetes operates the services. Varnish makes the cache decisions.
