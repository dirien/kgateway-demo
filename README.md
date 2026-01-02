# From ingress-nginx to Gateway API: A Modern Approach with kgateway

*By Engin Diri*

> **TL;DR:** ingress-nginx retires March 2026. Migrate to Gateway API. This post recommends kgateway for its 7-year production history and enterprise scale. [Jump to Decision Framework](#decision-framework) | [Jump to Part 2 Preview](#putting-it-all-together-a-pulumi-demo-coming-in-part-2)

If you have been running Kubernetes in production for any length of time, chances are you have encountered ingress-nginx. It has been the go-to ingress controller for years, powering countless production workloads across the globe. So when I read the announcement on November 11, 2025, that ingress-nginx is being retired, I knew this was going to be a significant moment for the Kubernetes community.

But here is the thing: this is not a crisis. It is an opportunity. An opportunity to finally move beyond the limitations of the traditional Ingress API and embrace something better. Beyond the technical limitations, the Ingress API's reliance on controller-specific annotations created what many call "Annotation Hell”—a fragmented ecosystem where configurations are non-portable and organizational governance becomes a nightmare. The Gateway API solves this with a standardized approach that works consistently across implementations. Let me take you through this transition and show you why the Gateway API is the path forward, and which implementation I chose for my projects.

## The News That Changed Everything

The Kubernetes SIG Network and Security Response Committee did not mince words in their [official announcement](https://kubernetes.io/blog/2025/11/11/ingress-nginx-retirement/). After March 2026, ingress-nginx will receive no further releases, no bugfixes, and no security vulnerability patches. The GitHub repositories will become read-only. If you are running ingress-nginx in production today, your deployments will continue to function, but you will be on your own.

The reason behind this decision is both understandable and heartbreaking. The project has been running on the dedication of just one or two developers who maintained it in their spare time, after hours and on weekends. Despite repeated calls for additional maintainers, the community response simply was not enough to sustain a project of this scale and importance. There is also the matter of technical debt. Features once considered flexible, like the "snippets" annotations that allow arbitrary NGINX configuration injection, are now viewed as security vulnerabilities. An attempted replacement controller called InGate never progressed to maturity, leaving the community without a clear path forward from within the project itself.

As the Kubernetes blog post notes: "In a lot of ways, Kubernetes wouldn't be where it is without Ingress NGINX, and we are grateful for so many years of incredible effort." It is a fitting tribute to a project that helped define how we think about ingress in Kubernetes.

Before you panic, let me clarify something important. The Ingress API itself is not going anywhere. What is being retired is the ingress-nginx controller, which is one specific implementation. NGINX as a web server is also completely unaffected since this is a Kubernetes project, not an NGINX product. The Helm charts and container images will remain available even after retirement, so existing deployments will not suddenly break.

If you are unsure whether your clusters are affected, you can check with a simple command:

```bash
kubectl get pods --all-namespaces --selector app.kubernetes.io/name=ingress-nginx
```

If this returns results, you have work to do.

Still, if you are like me and have ingress-nginx configurations scattered across your clusters, it is time to start planning.

## Understanding the Gateway API

Before we dive into alternatives, let me walk you through the Gateway API itself. If you are coming from the traditional Ingress world, some concepts will feel familiar while others represent a fundamental shift in how we think about traffic management. Understanding this foundation is essential for evaluating which implementation best fits your needs.

The Gateway API emerged from a recognition that the Ingress resource, while revolutionary in its time, had accumulated too much baggage. Every implementation handled advanced features differently, leading to a proliferation of annotations that made configurations non-portable. Want header-based routing? Check the documentation for your specific controller. Need weighted traffic splitting? Hope your implementation supports it, and figure out which annotation syntax to use.

The Gateway API solves this by being expressive from the start. Advanced features like header matching, weighted routing, and traffic policies are built into the specification itself, not bolted on through annotations. This means your configurations work consistently across implementations.

The API also introduces a role-oriented model that reflects how organizations actually operate. Infrastructure teams manage GatewayClass resources that define which controller handles traffic. Platform teams create Gateway resources that specify the entry points, listeners, and protocols. Application teams own HTTPRoute resources that define how their services receive traffic. This separation of concerns is not just organizational cleanliness. It enables self-service models where application teams can manage their own routing without needing cluster-admin privileges.

Let me show you how these pieces fit together. A GatewayClass is cluster-scoped and tells Kubernetes which controller should handle gateways of this type:

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: GatewayClass
metadata:
  name: kgateway
spec:
  controllerName: kgateway.dev/kgateway
```

A Gateway then references this class and defines the actual entry point for traffic:

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: my-gateway
  namespace: default
spec:
  gatewayClassName: kgateway
  listeners:
    - name: http
      port: 8080
      protocol: HTTP
      allowedRoutes:
        namespaces:
          from: All
```

Finally, an HTTPRoute attaches to the gateway and defines routing rules:

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: my-route
  namespace: default
spec:
  parentRefs:
    - name: my-gateway
  hostnames:
    - "example.com"
  rules:
    - matches:
        - path:
            type: PathPrefix
            value: /api
      backendRefs:
        - name: api-service
          port: 8080
```

Beyond HTTP, the Gateway API supports GRPCRoute for gRPC services, TCPRoute and UDPRoute for layer 4 traffic, and TLSRoute for TLS passthrough based on SNI. This protocol diversity alone makes it a massive improvement over traditional Ingress, which was fundamentally limited to HTTP and HTTPS.

### Cross-Namespace Routing and ReferenceGrant

One powerful feature of Gateway API is cross-namespace routing, which directly supports the role-oriented model. Platform teams can deploy a Gateway in an infrastructure namespace (like `gateway-system`), while application teams create HTTPRoutes in their own namespaces that reference that shared Gateway. This separation means application developers never need access to the infrastructure namespace—they manage only their routes.

However, this flexibility requires explicit permission. The **ReferenceGrant** resource is a Gateway API security feature that explicitly permits cross-namespace references. Without it, an HTTPRoute in one namespace cannot reference a Gateway or Service in another namespace. This prevents accidental or malicious cross-namespace access:

```yaml
apiVersion: gateway.networking.k8s.io/v1beta1
kind: ReferenceGrant
metadata:
  name: allow-routes-from-apps
  namespace: gateway-system  # The namespace being referenced
spec:
  from:
    - group: gateway.networking.k8s.io
      kind: HTTPRoute
      namespace: my-app  # The namespace making the reference
  to:
    - group: ""
      kind: Service
```

This declarative permission model means platform teams control exactly which namespaces can attach routes to their gateways—a significant security improvement over Ingress, where such boundaries did not exist.

## Looking at the Alternatives

Now that you understand the Gateway API foundation, let us evaluate the implementations available. Four options kept coming up in conversations and community discussions. Each takes a different approach to solving the same problem, and understanding their philosophies will help you make the right decision for your environment.

**NGINX Gateway Fabric** is the F5-backed implementation that leverages NGINX as its data plane. If you have spent years tuning NGINX configurations and have teams familiar with its operational model, this continuity might appeal to you. The project has reached production-ready status with version 2.3.0, and having F5's commercial support behind it provides peace of mind for enterprise environments. The raw throughput numbers are impressive, and the integration with F5's broader ecosystem including their Web Application Firewall adds enterprise-grade security capabilities.

**Traefik** takes a refreshingly different approach. Built as a single Go binary with no external dependencies, it embodies the cloud-native philosophy of simplicity and developer experience. What struck me most about Traefik is how quickly you can go from zero to a working setup. The configuration is fully declarative and GitOps-friendly, which aligns perfectly with modern deployment practices. If your team values rapid iteration and prefers convention over configuration, Traefik deserves serious consideration.

**Envoy Gateway** builds on the battle-tested Envoy Proxy, which achieved CNCF Graduated status and powers service meshes across the industry. What makes Envoy Gateway interesting is its governance model. No single commercial entity controls the project, and the community-driven development ensures the roadmap reflects actual user needs rather than corporate priorities. Since going GA in March 2024, it has achieved strong conformance to Gateway API specifications and attracts contributors from multiple companies. For AI workloads, the companion [Envoy AI Gateway](https://aigateway.envoyproxy.io/) project provides LLM routing, Model Context Protocol (MCP) support, and inference-aware load balancing built on the same foundation.

**kgateway** is the CNCF Sandbox project that evolved from Gloo Gateway, which Solo.io donated in March 2025. What immediately caught my attention was its heritage. This is not a new project chasing the Gateway API trend. Gloo Gateway has been running in production since 2018, accumulating seven years of real-world experience, over 1,200 releases, and more than 20 maintainers. kgateway uses Envoy as its data plane but differentiates itself with a battle-tested control plane optimized for scale and native AI capabilities through its Agentgateway component. If you need a gateway that handles both traditional microservices and LLM traffic natively, kgateway offers a unified solution worth evaluating alongside Envoy Gateway's AI capabilities.

| Aspect | NGINX Gateway Fabric | Traefik | Envoy Gateway | **kgateway** |
|--------|---------------------|---------|---------------|----------|
| **Base Technology** | NGINX (C) | Custom Go | Envoy Proxy (C++) | Envoy Proxy (C++) |
| **Maturity** | Production Ready | Mature | GA (v1.0+) | **Battle-tested (7+ years as Gloo)** |
| **Setup Complexity** | Medium | Low | Low | Low |
| **Commercial Support** | F5 Enterprise | Traefik Labs | Multiple vendors | Solo.io |
| **AI/LLM Support** | No | No | Via Envoy AI Gateway | **Native (Agentgateway)** |
| **Learning Curve** | Familiar for NGINX users | Gentle | Moderate | Moderate |
| **Community Size** | Growing | Large | Large | Established |
| **Best For** | Teams with NGINX expertise, high-throughput requirements | Teams prioritizing simplicity and rapid deployment | Standards-focused teams, multi-vendor environments | **Enterprise scale, AI workloads, Istio integration** |

### Decision Framework

To help you choose, consider these scenarios:

- **Choose NGINX Gateway Fabric if:** Your team has deep NGINX expertise, you need F5 commercial support, or you require maximum raw throughput and existing NGINX tuning knowledge.

- **Choose Traefik if:** You prioritize simplicity, want the fastest path to production, prefer a single-binary deployment, or need excellent developer experience with minimal operational overhead.

- **Choose Envoy Gateway if:** You value community governance without single-vendor control, want strong Gateway API conformance, need AI capabilities through the Envoy AI Gateway project, or prefer Envoy's ecosystem.

- **Choose kgateway if:** You need proven enterprise scale (7+ years in production), want native AI gateway capabilities without separate components, require Istio ambient mesh integration, or need advanced Day 2 Operations features.

After evaluating all four, I chose kgateway for my projects, which include both traditional APIs and emerging AI workloads. The rest of this post explains why in more detail.

## Migrating from Ingress to Gateway API

If you are ready to make the jump, the Gateway API project provides an [official migration guide](https://gateway-api.sigs.k8s.io/guides/getting-started/migrating-from-ingress/) that walks you through the process. The migration involves three main steps.

First, you define a Gateway resource. Unlike Ingress, which implicitly opens ports 80 and 443, Gateway requires you to explicitly create listeners for your traffic. This is actually a feature, not a limitation. You have precise control over what ports are open, what protocols are accepted, and how TLS termination is handled.

Second, you create HTTPRoute resources to replace your Ingress routing rules. Each HTTPRoute attaches to a Gateway listener via parent references. If your Ingress resource handles multiple hostnames, you might split these into separate HTTPRoute resources, though that is not strictly required. The routing rules themselves translate fairly directly, with path and host matching working similarly to what you know from Ingress.

Third, you configure advanced features using HTTPRoute filters instead of annotations. This is where you will notice the biggest difference. Features like TLS redirects, header manipulation, and traffic splitting that required implementation-specific annotations in Ingress are now first-class citizens in the Gateway API specification.

One significant conceptual shift is the separation of personas. The Ingress model treats all users as equivalent, but Gateway API recognizes that different people have different responsibilities. Cluster operators define the Gateway resources that establish entry points, while application developers create HTTPRoute resources that configure routing for their services. This separation enables self-service models where developers can manage their own routing without needing elevated privileges.

To help automate the conversion, the Kubernetes SIG Network maintains the **[ingress2gateway](https://github.com/kubernetes-sigs/ingress2gateway)** tool. This is your most actionable starting point for migration—it can convert your existing Ingress resources to Gateway API equivalents, giving you a foundation to build from. The output should always be reviewed and tested, but it significantly reduces the manual effort required.

### Migration Planning

Before diving into the migration, take time to scope the effort:

**1. Assess Your Current State**
```bash
# Count your Ingress resources across all namespaces
kubectl get ingress -A | wc -l

# List all Ingress resources with their hosts
kubectl get ingress -A -o jsonpath='{range .items[*]}{.metadata.namespace}/{.metadata.name}: {.spec.rules[*].host}{"\n"}{end}'
```

**2. Plan for Parallel Running**
Run kgateway alongside ingress-nginx during the transition period. This allows you to:
- Migrate services incrementally without downtime
- Validate Gateway API configurations before cutting over
- Quickly rollback if issues arise

**3. Keep Your Rollback Plan Simple**
- Retain your Ingress manifests in version control
- During migration, both controllers can serve traffic to different services
- If needed, scale down kgateway and scale up ingress-nginx pods

## Why kgateway Stands Out

Now we get to the heart of this post. Among all the Gateway API implementations I evaluated, kgateway consistently stood out, and the reasons go beyond just checking feature boxes.

First, let me address the elephant in the room: maturity. kgateway is not some new project riding the Gateway API hype wave. It started life as Gloo Gateway back in 2018, accumulating seven years of production experience before being donated to the CNCF in March 2025. Over 1,200 artifacts have been released during that time, and the project has more than 20 maintainers, with at least four coming from outside Solo.io. When you choose kgateway, you are choosing battle-tested software, not a promising experiment.

The architecture reflects those years of learning. kgateway implements a dual control plane that can manage both Envoy for traditional microservices and Agentgateway for AI workloads. The control plane itself uses the krt framework, originally developed for Istio, which solves a critical Day 2 Operations challenge at scale. Traditional snapshot-based approaches recalculate the entire configuration on every change. In a Kubernetes cluster where pods come and go constantly, this becomes a bottleneck. The krt framework tracks dependencies precisely, recalculating only what actually changed. The result is a control plane that [handles over 10,000 routes and backends](https://kgateway.dev/blog/design-kgateway-for-scalability/) without breaking a sweat—critical for platform teams managing large-scale deployments.

Let me be clear about AI capabilities: if you have AI workloads, kgateway offers native support through its Agentgateway component—a Rust-based data plane built specifically for LLM traffic with first-class Model Context Protocol (MCP) support, token-based rate limiting, and inference-aware routing. Envoy Gateway provides similar capabilities through its [Envoy AI Gateway](https://aigateway.envoyproxy.io/) project, so both are solid choices for AI workloads. For teams without AI requirements, kgateway's maturity, krt framework efficiency, and enterprise-scale capabilities are the primary differentiators.

The feature set extends well beyond AI, of course. Here is how kgateway's approach differs from alternatives:

- **Route Delegation:** Unlike other implementations that require all routes in a single resource or namespace, kgateway lets you split large routing configurations across teams with clear inheritance rules for policies. This enables true multi-tenancy where each team owns their routes.

- **Security Integration:** While all implementations offer TLS, kgateway provides seamless mTLS integration with Istio ambient mesh, external authorization via OPA or custom services, WAF capabilities, and CORS/CSRF protection—all configured through Gateway API extensions rather than controller-specific annotations.

- **Traffic Management:** Beyond standard weighted routing, kgateway offers request/response transformations, session affinity with multiple algorithms, and traffic mirroring for safe production testing—features that often require Envoy expertise to configure in other implementations.

kgateway is also the [first project to serve as a pluggable Istio ambient mesh waypoint](https://kgateway.dev/blog/extend-istio-ambient-kgateway-waypoint/), enabling Layer 7 capabilities that are not possible with Istio's reference implementation. If you are already invested in Istio or considering ambient mesh, this integration is significant.

## Putting It All Together: A Pulumi Demo (Coming in Part 2)

Theory is valuable, but seeing it in action is better. While I cannot fit the full automation code into this overview, I am currently finalizing a comprehensive **Pulumi Infrastructure-as-Code module** that automates this entire stack.

In **Part 2 of this series**, I will release the complete source code and a step-by-step guide to deploying:

1.  **DigitalOcean Kubernetes Cluster:** A production-ready DOKS cluster with appropriate node sizing.
2.  **kgateway Installation:** Automated Helm deployment of the kgateway control plane and CRDs.
3.  **Gateway API Resources:** Pre-configured `GatewayClass`, `Gateway`, and `HTTPRoute` resources demonstrating best practices.
4.  **AI Inference Stack:** A local Ollama deployment coupled with **Agentgateway** routing for LLM traffic—showing off the "Day 2" AI capabilities I mentioned earlier.

This upcoming guide will be a "one-click" experience to spin up a modern, AI-ready gateway environment.

Here is a preview of the main infrastructure code in `index.ts`:

```typescript
import * as pulumi from "@pulumi/pulumi";
import * as digitalocean from "@pulumi/digitalocean";
import * as k8s from "@pulumi/kubernetes";

// Configuration
const config = new pulumi.Config();
const clusterName = config.get("clusterName") || "kgateway-demo-cluster";
const region = config.get("region") || "fra1";
const nodeSize = config.get("nodeSize") || "s-2vcpu-4gb";
const nodeCount = config.getNumber("nodeCount") || 2;
const k8sVersion = config.get("k8sVersion") || "1.32.10-do.2";

// Create a DigitalOcean Kubernetes cluster
const cluster = new digitalocean.KubernetesCluster(clusterName, {
    name: clusterName,
    region: region,
    version: k8sVersion,
    nodePool: {
        name: "default-pool",
        size: nodeSize,
        nodeCount: nodeCount,
    },
});

// Create a Kubernetes provider using the cluster's kubeconfig
const k8sProvider = new k8s.Provider("k8s-provider", {
    kubeconfig: cluster.kubeConfigs[0].rawConfig,
});

// Install Gateway API CRDs (standard channel)
const gatewayApiCrds = new k8s.yaml.ConfigFile("gateway-api-crds", {
    file: "https://github.com/kubernetes-sigs/gateway-api/releases/download/v1.4.0/standard-install.yaml",
}, { provider: k8sProvider });

// Create kgateway-system namespace
const kgatewayNamespace = new k8s.core.v1.Namespace("kgateway-system", {
    metadata: {
        name: "kgateway-system",
    },
}, { provider: k8sProvider });

// Install kgateway CRDs via Helm
const kgatewayCrds = new k8s.helm.v3.Release("kgateway-crds", {
    chart: "oci://cr.kgateway.dev/kgateway-dev/charts/kgateway-crds",
    version: "v2.1.2",
    namespace: kgatewayNamespace.metadata.name,
    createNamespace: false,
}, { provider: k8sProvider, dependsOn: [gatewayApiCrds, kgatewayNamespace] });

// Install kgateway control plane via Helm
const kgateway = new k8s.helm.v3.Release("kgateway", {
    chart: "oci://cr.kgateway.dev/kgateway-dev/charts/kgateway",
    version: "v2.1.2",
    namespace: kgatewayNamespace.metadata.name,
    createNamespace: false,
}, { provider: k8sProvider, dependsOn: [kgatewayCrds] });

// Create hello-world namespace
const helloWorldNamespace = new k8s.core.v1.Namespace("hello-world", {
    metadata: {
        name: "hello-world",
    },
}, { provider: k8sProvider });

// Deploy hello world application (using httpbin as shown in kgateway docs)
const helloWorldLabels = { app: "httpbin" };

const helloWorldDeployment = new k8s.apps.v1.Deployment("httpbin", {
    metadata: {
        name: "httpbin",
        namespace: helloWorldNamespace.metadata.name,
    },
    spec: {
        replicas: 1,
        selector: {
            matchLabels: helloWorldLabels,
        },
        template: {
            metadata: {
                labels: helloWorldLabels,
            },
            spec: {
                containers: [{
                    name: "httpbin",
                    image: "mccutchen/go-httpbin:v2.15.0",
                    ports: [{
                        containerPort: 8080,
                        name: "http",
                    }],
                }],
            },
        },
    },
}, { provider: k8sProvider, dependsOn: [helloWorldNamespace] });

const helloWorldService = new k8s.core.v1.Service("httpbin", {
    metadata: {
        name: "httpbin",
        namespace: helloWorldNamespace.metadata.name,
    },
    spec: {
        selector: helloWorldLabels,
        ports: [{
            port: 8000,
            targetPort: 8080,
            name: "http",
        }],
    },
}, { provider: k8sProvider, dependsOn: [helloWorldDeployment] });

// Create GatewayClass for kgateway
const gatewayClass = new k8s.apiextensions.CustomResource("kgateway-gateway-class", {
    apiVersion: "gateway.networking.k8s.io/v1",
    kind: "GatewayClass",
    metadata: {
        name: "kgateway",
    },
    spec: {
        controllerName: "kgateway.dev/kgateway",
    },
}, { provider: k8sProvider, dependsOn: [kgateway] });

// Create Gateway with LoadBalancer service (matching kgateway docs pattern)
const gateway = new k8s.apiextensions.CustomResource("http-gateway", {
    apiVersion: "gateway.networking.k8s.io/v1",
    kind: "Gateway",
    metadata: {
        name: "http",
        namespace: kgatewayNamespace.metadata.name,
    },
    spec: {
        gatewayClassName: "kgateway",
        listeners: [{
            name: "http",
            port: 8080,
            protocol: "HTTP",
            allowedRoutes: {
                namespaces: {
                    from: "All",
                },
            },
        }],
    },
}, { provider: k8sProvider, dependsOn: [gatewayClass] });

// Create HTTPRoute for httpbin application
// Using wildcard *.nip.io hostname to support nip.io dynamic DNS
const httpRoute = new k8s.apiextensions.CustomResource("httpbin-route", {
    apiVersion: "gateway.networking.k8s.io/v1",
    kind: "HTTPRoute",
    metadata: {
        name: "httpbin",
        namespace: helloWorldNamespace.metadata.name,
    },
    spec: {
        parentRefs: [{
            name: "http",
            namespace: kgatewayNamespace.metadata.name,
        }],
        // Using wildcard hostname for nip.io
        // nip.io resolves any *.IP.nip.io to that IP
        // e.g., httpbin.1.2.3.4.nip.io resolves to 1.2.3.4
        hostnames: [
            "*.nip.io",
        ],
        rules: [{
            backendRefs: [{
                name: "httpbin",
                port: 8000,
            }],
        }],
    },
}, { provider: k8sProvider, dependsOn: [gateway, helloWorldService] });

// Create a reference grant to allow the HTTPRoute to reference the service cross-namespace
const referenceGrant = new k8s.apiextensions.CustomResource("httpbin-reference-grant", {
    apiVersion: "gateway.networking.k8s.io/v1beta1",
    kind: "ReferenceGrant",
    metadata: {
        name: "allow-gateway-to-httpbin",
        namespace: helloWorldNamespace.metadata.name,
    },
    spec: {
        from: [{
            group: "gateway.networking.k8s.io",
            kind: "HTTPRoute",
            namespace: helloWorldNamespace.metadata.name,
        }],
        to: [{
            group: "",
            kind: "Service",
        }],
    },
}, { provider: k8sProvider, dependsOn: [gatewayApiCrds] });

// Create a LoadBalancer Service for the Gateway proxy
// This gives us direct control over the Service and its LoadBalancer IP
const gatewayProxyService = new k8s.core.v1.Service("gateway-proxy", {
    metadata: {
        name: "gateway-proxy",
        namespace: kgatewayNamespace.metadata.name,
    },
    spec: {
        type: "LoadBalancer",
        selector: {
            "gateway.networking.k8s.io/gateway-name": "http",
        },
        ports: [{
            name: "http",
            port: 8080,
            targetPort: 8080,
            protocol: "TCP",
        }],
    },
}, { provider: k8sProvider, dependsOn: [gateway] });

// Extract the LoadBalancer IP from our managed Service
const gatewayIP = gatewayProxyService.status.apply(status => {
    const ingress = status?.loadBalancer?.ingress;
    if (ingress && ingress.length > 0) {
        return ingress[0].ip || ingress[0].hostname || "pending";
    }
    return "pending";
});

// Exports
export const clusterNameOutput = cluster.name;
export const clusterEndpoint = cluster.endpoint;
export const kubeconfig = pulumi.secret(cluster.kubeConfigs[0].rawConfig);

// Export the LoadBalancer IP and nip.io URL
export const gatewayLoadBalancerIP = gatewayIP;
export const httpbinUrl = gatewayIP.apply(ip =>
    ip !== "pending" ? `http://httpbin.${ip}.nip.io:8080/get` : "Waiting for LoadBalancer IP..."
);
```

**A Note on nip.io:** This demo uses [nip.io](https://nip.io), a free wildcard DNS service that resolves any `*.IP.nip.io` hostname to that IP address. For example, `httpbin.203.0.113.50.nip.io` resolves to `203.0.113.50`. This eliminates the need to configure DNS records during demos and testing.

> **Stay Tuned:** Subscribe to the feed or check back next week for "Part 2: Automating kgateway with Pulumi."

## Where Do We Go From Here?

## The Short-Term Option: A Quick Migration to Traefik

I understand that not everyone has the luxury of time. If your organization needs an immediate replacement and cannot yet invest in a full Gateway API migration, there is a pragmatic middle ground. Traefik offers a [migration path from ingress-nginx](https://traefik.io/blog/migrate-from-ingress-nginx-to-traefik-now) that lets you continue using the traditional Ingress API while buying time to plan your Gateway API adoption.

The migration is relatively straightforward because Traefik supports ingress-nginx annotations through compatibility layers. You can swap out your ingress controller without rewriting all your Ingress manifests, giving your team breathing room to learn the Gateway API properly. This approach makes sense if you are under pressure to act before March 2026 but want to avoid a rushed Gateway API implementation that you might regret later.

That said, I would treat this as a stepping stone, not a destination. The Ingress API has fundamental limitations that the Gateway API was designed to overcome. Once you have stabilized on Traefik, start planning your Gateway API migration as the next phase. Traefik itself has excellent Gateway API support, so you can even stay with the same technology while graduating to the more powerful API.

## Where Do We Go From Here?

The retirement of ingress-nginx is not an ending. It is a beginning. The Gateway API represents a genuine leap forward in how we manage traffic in Kubernetes, and kgateway provides an implementation that combines the maturity of seven years of production use with forward-looking features for AI workloads.

If you are currently running ingress-nginx, I encourage you to start your migration planning now. March 2026 feels distant, but production migrations have a way of taking longer than expected. Begin by setting up a test environment with kgateway and experimenting with the Gateway API. Identify your current Ingress configurations and map out how they translate to HTTPRoute resources. Plan a phased rollout that lets you validate each step before committing fully.

The future of Kubernetes networking is here. It is time to embrace it.

## Resources

For further reading, I recommend starting with the official [Gateway API documentation](https://gateway-api.sigs.k8s.io/), which provides comprehensive guides and examples. The [migration guide from Ingress](https://gateway-api.sigs.k8s.io/guides/getting-started/migrating-from-ingress/) is particularly useful if you are planning your transition, and the **[ingress2gateway](https://github.com/kubernetes-sigs/ingress2gateway)** tool can automate much of the conversion work.

The [kgateway documentation](https://kgateway.dev/) covers installation, configuration, and advanced features in detail. For understanding kgateway's scalability approach, the [Designing kgateway for Scalability](https://kgateway.dev/blog/design-kgateway-for-scalability/) blog post explains the krt framework and 10,000+ route benchmarks. The [Kubernetes blog post on ingress-nginx retirement](https://kubernetes.io/blog/2025/11/11/ingress-nginx-retirement/) provides the full context on the deprecation timeline.

If you are exploring AI gateway capabilities, both [kgateway's AI documentation](https://kgateway.dev/docs/ai/setup/) and the [Envoy AI Gateway](https://aigateway.envoyproxy.io/) project are worth reviewing.

For those considering the short-term Traefik migration path, their [migration guide from ingress-nginx](https://traefik.io/blog/migrate-from-ingress-nginx-to-traefik-now) walks through the process of switching controllers while staying on the Ingress API.