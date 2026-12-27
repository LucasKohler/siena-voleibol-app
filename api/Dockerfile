# Imagem da API para a hospedagem. O pg_dump do backup diário precisa ser da
# mesma versão principal do PostgreSQL (17) ou mais nova.
FROM --platform=$BUILDPLATFORM golang:1.26-alpine AS compilar
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o /api ./cmd/api

FROM --platform=linux/amd64 alpine:3.22
RUN apk add --no-cache ca-certificates tzdata postgresql17-client
COPY --from=compilar /api /usr/local/bin/api
USER nobody
EXPOSE 8080
ENTRYPOINT ["api"]
