-- Initialize PostgreSQL 16 extensions and multi-service schemas for Fonex Omni
-- Architecture decision A10: single Postgres 16 + pgvector instance with isolated schemas

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE SCHEMA IF NOT EXISTS omni;
CREATE SCHEMA IF NOT EXISTS omni_ai;
CREATE SCHEMA IF NOT EXISTS omni_flows;
CREATE SCHEMA IF NOT EXISTS omni_voice;
CREATE SCHEMA IF NOT EXISTS analytics;

-- PostgreSQL's own 100 connections are too few for all services and one more worker. A server gets its numbers from
-- deploy/size-server.sh.
ALTER SYSTEM SET max_connections = 200;
