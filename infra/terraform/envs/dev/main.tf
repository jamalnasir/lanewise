# Dev environment root module. Wire up modules as they are built:
#   network (VPC, subnets) -> eks -> aurora -> elasticache -> msk -> opensearch -> s3
terraform {
  required_version = ">= 1.9"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.80" }
  }
  # backend "s3" { bucket = "<state-bucket>" key = "dev/terraform.tfstate" region = "us-west-2" }
}

provider "aws" {
  region = var.region
  default_tags { tags = { project = "shipping-logistics", env = "dev" } }
}

variable "region" {
  type    = string
  default = "us-west-2"
}

resource "aws_s3_bucket" "labels" {
  bucket_prefix = "shipping-logistics-labels-dev-"
}

resource "aws_s3_bucket_public_access_block" "labels" {
  bucket                  = aws_s3_bucket.labels.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}
