FROM docker.io/apache/couchdb:3
COPY --chown=couchdb:couchdb --chmod=0644 singlenode.ini /opt/couchdb/etc/local.d/10-single-node.ini
