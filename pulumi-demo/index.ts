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
