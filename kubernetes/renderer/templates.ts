/** Starting points for "create": the manifests people write most, with a namespace where one belongs. */
export interface KubeTemplate {
  id: string;
  label: string;
  /** The YAML, given the namespace the tab is on (empty: none chosen). */
  yaml: (namespace: string) => string;
}

const ns = (namespace: string, indent = '  ') =>
  namespace ? `\n${indent}namespace: ${namespace}` : '';

export const KUBE_TEMPLATES: KubeTemplate[] = [
  {
    id: 'blank',
    label: 'Blank',
    yaml: () => '# apiVersion: v1\n# kind: ConfigMap\n# metadata:\n#   name: example\n'
  },
  {
    id: 'namespace',
    label: 'Namespace',
    yaml: () => 'apiVersion: v1\nkind: Namespace\nmetadata:\n  name: example\n'
  },
  {
    id: 'deployment',
    label: 'Deployment',
    yaml: n => `apiVersion: apps/v1
kind: Deployment
metadata:
  name: web${ns(n)}
  labels:
    app: web
spec:
  replicas: 2
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web
    spec:
      containers:
        - name: web
          image: nginx:1.27
          ports:
            - name: http
              containerPort: 80
          resources:
            requests:
              cpu: 50m
              memory: 64Mi
            limits:
              memory: 128Mi
`
  },
  {
    id: 'service',
    label: 'Service',
    yaml: n => `apiVersion: v1
kind: Service
metadata:
  name: web${ns(n)}
spec:
  selector:
    app: web
  ports:
    - name: http
      port: 80
      targetPort: http
`
  },
  {
    id: 'configmap',
    label: 'ConfigMap',
    yaml: n => `apiVersion: v1
kind: ConfigMap
metadata:
  name: settings${ns(n)}
data:
  LOG_LEVEL: info
`
  },
  {
    id: 'secret',
    label: 'Secret',
    yaml: n => `apiVersion: v1
kind: Secret
metadata:
  name: credentials${ns(n)}
type: Opaque
stringData:
  username: change-me
  password: change-me
`
  },
  {
    id: 'job',
    label: 'Job',
    yaml: n => `apiVersion: batch/v1
kind: Job
metadata:
  name: once${ns(n)}
spec:
  backoffLimit: 2
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: once
          image: busybox:1.36
          command: ["sh", "-c", "echo done"]
`
  },
  {
    id: 'cronjob',
    label: 'CronJob',
    yaml: n => `apiVersion: batch/v1
kind: CronJob
metadata:
  name: nightly${ns(n)}
spec:
  schedule: "0 3 * * *"
  jobTemplate:
    spec:
      template:
        spec:
          restartPolicy: OnFailure
          containers:
            - name: nightly
              image: busybox:1.36
              command: ["sh", "-c", "date"]
`
  },
  {
    id: 'ingress',
    label: 'Ingress',
    yaml: n => `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web${ns(n)}
spec:
  rules:
    - host: web.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: web
                port:
                  name: http
`
  },
  {
    id: 'pvc',
    label: 'PersistentVolumeClaim',
    yaml: n => `apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: data${ns(n)}
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests:
      storage: 1Gi
`
  }
];
