# Tarvis

A personal AI coding and computer assistant.

## Overview

Tarvis is an autonomous personal AI coding and computer assistant designed to assist with coding tasks, provide insights, and automate workflows. It leverages advanced AI and automation to enhance productivity and efficiency.

## Purpose

The purpose of Tarvis is to act as a personal assistant for developers, helping with tasks such as code generation, debugging, and automation. It is built to integrate seamlessly with existing development workflows.

## Architecture

Tarvis is built using the following technologies and tools:
- Node.js
- JavaScript
- PowerShell
- JSON

## Components

- **Agent**: The core component that handles tasks and interacts with the user.
- **Command Interpreter**: Parses and executes commands.
- **AI Assistant**: Provides AI-driven insights and assistance.

## Tools and Capabilities

- Code generation and modification
- Debugging assistance
- Automation of repetitive tasks
- Integration with development tools and environments

## How the Agent Works

The agent is responsible for interpreting user commands, executing tasks, and providing feedback. It uses a combination of predefined rules and AI-driven logic to accomplish its tasks.

## How to Run Tarvis

1. Clone the repository.
2. Install the required dependencies using `npm install`.
3. Run the agent using `node agent/agent.js`.

## Verification

After running Tarvis, ensure that it is functioning as expected by testing its capabilities and verifying its output.

## Autonomous coding worker

Tarvis can run coding tasks against an approved workspace without requiring source files to be pasted into chat.

The always-on Tarvis server can delegate filesystem, Git, test, build, and command operations to `worker/codingWorker.js` on the development machine.

Configure:

- `TARVIS_CODING_WORKER_URL`
- `TARVIS_CODING_WORKER_TOKEN`
- `TARVIS_WORKSPACE_ROOTS`

The worker enforces the approved workspace roots and requires the bearer token when one is configured.

Long-running tasks are persisted under `data/agent-tasks/` and can be resumed through the agent task API.
