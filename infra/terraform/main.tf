# GKE Autopilot, Cloud SQL for PostgreSQL, Memorystore for Redis, Artifact Registry and the secrets
# the runtime reads. Validated in CI (terraform validate); not applied from this repository.
terraform {
  required_version = ">= 1.6"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 6.0"
    }
  }
}

provider "google" {
  project = var.project
  region  = var.region
}

variable "project" {
  type        = string
  description = "GCP project id"
}

variable "region" {
  type    = string
  default = "europe-north1"
}

resource "google_compute_network" "vpc" {
  name                    = "concierge"
  auto_create_subnetworks = false
}

resource "google_compute_subnetwork" "nodes" {
  name                     = "concierge-nodes"
  ip_cidr_range            = "10.10.0.0/20"
  region                   = var.region
  network                  = google_compute_network.vpc.id
  private_ip_google_access = true
}

resource "google_compute_global_address" "private_services" {
  name          = "concierge-private-services"
  purpose       = "VPC_PEERING"
  address_type  = "INTERNAL"
  address       = "10.20.0.0"
  prefix_length = 16
  network       = google_compute_network.vpc.id
}

resource "google_service_networking_connection" "private" {
  network                 = google_compute_network.vpc.id
  service                 = "servicenetworking.googleapis.com"
  reserved_peering_ranges = [google_compute_global_address.private_services.name]
}

resource "google_container_cluster" "runtime" {
  name                = "concierge"
  location            = var.region
  enable_autopilot    = true
  network             = google_compute_network.vpc.id
  subnetwork          = google_compute_subnetwork.nodes.id
  deletion_protection = true

  private_cluster_config {
    enable_private_nodes    = true
    enable_private_endpoint = false
  }
}

resource "google_sql_database_instance" "ledger" {
  name             = "concierge-ledger"
  database_version = "POSTGRES_16"
  region           = var.region
  depends_on       = [google_service_networking_connection.private]

  settings {
    tier              = "db-custom-2-7680"
    availability_type = "REGIONAL"
    ip_configuration {
      ipv4_enabled    = false
      private_network = google_compute_network.vpc.id
    }
    backup_configuration {
      enabled                        = true
      point_in_time_recovery_enabled = true
    }
  }
  deletion_protection = true
}

resource "google_sql_database" "concierge" {
  name     = "concierge"
  instance = google_sql_database_instance.ledger.name
}

resource "google_redis_instance" "cache" {
  name                    = "concierge-cache"
  tier                    = "STANDARD_HA"
  memory_size_gb          = 2
  region                  = var.region
  authorized_network      = google_compute_network.vpc.id
  connect_mode            = "PRIVATE_SERVICE_ACCESS"
  transit_encryption_mode = "SERVER_AUTHENTICATION"
  depends_on              = [google_service_networking_connection.private]
}

resource "google_artifact_registry_repository" "images" {
  location      = var.region
  repository_id = "concierge"
  format        = "DOCKER"
}

resource "google_secret_manager_secret" "runtime" {
  for_each  = toset(["database-url", "redis-url", "event-webhook-secret", "anthropic-api-key"])
  secret_id = "concierge-runtime-${each.key}"
  replication {
    auto {}
  }
}

resource "google_service_account" "runtime" {
  account_id   = "concierge-runtime"
  display_name = "concierge runtime (workload identity)"
}

resource "google_secret_manager_secret_iam_member" "runtime_reads" {
  for_each  = google_secret_manager_secret.runtime
  secret_id = each.value.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.runtime.email}"
}

output "cluster" {
  value = google_container_cluster.runtime.name
}
