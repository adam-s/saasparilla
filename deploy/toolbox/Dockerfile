# The cluster toolbox: kubectl, kind and flux, in a container.
#
# WHY THIS EXISTS INSTEAD OF `brew install`. kind is Kubernetes-IN-DOCKER — the
# cluster was always going to be containers; only the CLI wanted to live on the
# maintainer's machine, and it does not have to. Mount the Docker socket and
# the toolbox drives the host's Docker exactly as a host binary would.
#
# Three things this buys over a package manager:
#
#   1. Nothing lands on the host. M7 already set this precedent (DECISIONS
#      T8.1): abctl was installed from a GitHub release rather than the
#      Homebrew tap, because that tap "demands an explicit `brew trust` on the
#      maintainer's machine, which is not a decision a builder should make for
#      them". A toolbox image is that principle finished.
#   2. Versions are PINNED IN A REVIEWED FILE rather than whatever brew
#      resolved that afternoon — AGENTS.md requires looking up current stable
#      and never pinning from memory. Each version below was looked up on
#      2026-08-13 from the project's own release API.
#   3. Portability. A Linux or Windows/WSL2 contributor runs the same image,
#      so "clone and work" does not fork per platform.
#
# Integrity note, stated rather than implied: each binary is verified against
# the checksum ITS OWN PUBLISHER ships next to the release. That defends
# against a corrupted or tampered download in transit; it does not defend
# against a compromised upstream release, which would require pinning the
# digest here and re-pinning on every bump. For a local, credential-free lab
# that is the proportionate line — and naming where the line is drawn is the
# point of this paragraph.
FROM alpine:3.22

# Looked up 2026-08-13 from each project's release API; bump deliberately.
ARG KUBECTL_VERSION=v1.36.3
ARG KIND_VERSION=v0.32.0
ARG FLUX_VERSION=2.9.4

# TARGETARCH is amd64 or arm64 — set by buildx from the host. The whole point
# is that an Apple Silicon laptop and an x86 CI runner build the same image
# definition and each gets its own correct binaries.
ARG TARGETARCH

# docker-cli talks to the mounted socket; git is what `flux bootstrap` uses to
# clone and commit; curl/bash for the fetches and for readable inline scripts.
RUN apk add --no-cache bash curl git docker-cli jq yq

RUN set -eux; \
    # kubectl — publisher ships a .sha256 beside the binary.
    curl -fsSLo /usr/local/bin/kubectl \
      "https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/${TARGETARCH}/kubectl"; \
    curl -fsSLo /tmp/kubectl.sha256 \
      "https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/${TARGETARCH}/kubectl.sha256"; \
    echo "$(cat /tmp/kubectl.sha256)  /usr/local/bin/kubectl" | sha256sum -c -; \
    chmod +x /usr/local/bin/kubectl; \
    \
    # kind — one checksum file covers every asset in the release.
    curl -fsSLo /usr/local/bin/kind \
      "https://github.com/kubernetes-sigs/kind/releases/download/${KIND_VERSION}/kind-linux-${TARGETARCH}"; \
    curl -fsSLo /tmp/kind.sha256 \
      "https://github.com/kubernetes-sigs/kind/releases/download/${KIND_VERSION}/kind-linux-${TARGETARCH}.sha256sum"; \
    awk '{print $1}' /tmp/kind.sha256 | sed "s|$|  /usr/local/bin/kind|" | sha256sum -c -; \
    chmod +x /usr/local/bin/kind; \
    \
    # flux — checksums.txt lists every archive; grep ours out of it.
    curl -fsSLo /tmp/flux.tar.gz \
      "https://github.com/fluxcd/flux2/releases/download/v${FLUX_VERSION}/flux_${FLUX_VERSION}_linux_${TARGETARCH}.tar.gz"; \
    curl -fsSLo /tmp/flux_checksums.txt \
      "https://github.com/fluxcd/flux2/releases/download/v${FLUX_VERSION}/flux_${FLUX_VERSION}_checksums.txt"; \
    grep "flux_${FLUX_VERSION}_linux_${TARGETARCH}.tar.gz" /tmp/flux_checksums.txt \
      | awk '{print $1}' | sed "s|$|  /tmp/flux.tar.gz|" | sha256sum -c -; \
    tar -xzf /tmp/flux.tar.gz -C /usr/local/bin flux; \
    chmod +x /usr/local/bin/flux; \
    rm -rf /tmp/*

# Where scripts/cluster.mjs mounts the repo. Manifests are read from here and
# `flux bootstrap` writes clusters/local/ back into the working tree.
WORKDIR /repo

# Proof the image is what it claims, readable in the build log and by
# `pnpm cluster versions`. A toolbox that cannot say what it contains is a
# black box with extra steps.
RUN kubectl version --client=true -o yaml | head -3 && kind version && flux --version

ENTRYPOINT ["/bin/bash", "-lc"]
