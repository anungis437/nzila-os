# Operations image only. It cannot replace the application release manifest.
# Qualification uses the exact app-source pinned public Node base and no admission.
# The default admitted stage uses the qualified application image digest instead.
ARG QUALIFIED_APPLICATION_IMAGE
FROM ${QUALIFIED_APPLICATION_IMAGE} AS packaged
ARG OPERATOR_SOURCE_SHA
LABEL org.opencontainers.image.revision=${OPERATOR_SOURCE_SHA} \
      org.opencontainers.image.source="https://github.com/anungis437/nzila-os" \
      org.nzila.operation="ue-v2-staging-preserve-data-forward-upgrade" \
      org.nzila.operator-source=${OPERATOR_SOURCE_SHA}
COPY --chown=1001:1001 forward-operator/ /app/ue-forward-upgrade/
ENV UE_UPGRADE_ASSETS=/app/ue-forward-upgrade/assets
USER 1001:1001
ENTRYPOINT ["node", "/app/ue-forward-upgrade/main.cjs"]
CMD []

FROM packaged AS qualification
ARG APPLICATION_SOURCE
ARG QUALIFICATION_OWNER
LABEL org.nzila.package-phase="UNADMITTED_QUALIFICATION_ONLY" \
      org.nzila.application-source="UNADMITTED" \
      org.nzila.application-image="UNADMITTED" \
      org.nzila.package-source=${APPLICATION_SOURCE} \
      org.nzila.qualification-owner=${QUALIFICATION_OWNER}

FROM packaged AS admitted
ARG QUALIFIED_APPLICATION_IMAGE
ARG APPLICATION_SOURCE
LABEL org.nzila.package-phase="ADMITTED_STAGING_OPERATOR" \
      org.nzila.application-source=${APPLICATION_SOURCE} \
      org.nzila.application-image=${QUALIFIED_APPLICATION_IMAGE}
